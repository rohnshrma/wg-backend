/**
 * WhatsApp Cloud API setup helper. Run it where the secrets already live
 * (the Render shell), so the access token and PIN never travel anywhere else:
 *
 *   node dist/scripts/whatsappSetup.js status
 *   node dist/scripts/whatsappSetup.js request-code [SMS|VOICE]
 *   node dist/scripts/whatsappSetup.js verify-code 123456
 *   WHATSAPP_PIN=123456 node dist/scripts/whatsappSetup.js register
 *   node dist/scripts/whatsappSetup.js subscribe-app
 *   node dist/scripts/whatsappSetup.js seed-templates
 *   node dist/scripts/whatsappSetup.js submit-templates [name …]   (syncs first; only submits what Meta doesn't have)
 *   node dist/scripts/whatsappSetup.js sync-templates
 *   node dist/scripts/whatsappSetup.js switch on|off
 *   node dist/scripts/whatsappSetup.js alert-numbers 918766367815[,91…]
 *   node dist/scripts/whatsappSetup.js justdial-senders <SENDER-ID>[,…]
 *   node dist/scripts/whatsappSetup.js test-template <name> <your-number> [param1] [param2]
 *
 * Prints only Meta's responses and our status summary. Never prints the
 * token, app secret or PIN.
 */
import mongoose from 'mongoose';
import connectDB from '../config/database';
import WhatsAppTemplate from '../models/WhatsAppTemplate';
import WhatsAppSettings, { getWhatsAppSettings } from '../models/WhatsAppSettings';
import { sendTemplateMessage } from '../services/whatsappService';
import {
  getWhatsAppHealth,
  registerNumber,
  requestVerificationCode,
  subscribeAppToWaba,
  verifyCode,
} from '../services/whatsappAccountService';
import { seedTemplates, submitTemplate, syncTemplates } from '../services/whatsappTemplateService';
import { TEMPLATE_DEFINITIONS } from '../whatsapp/templateDefinitions';

const USAGE = `Commands: status | request-code [SMS|VOICE] | verify-code <code> | register (PIN via WHATSAPP_PIN env) | subscribe-app | seed-templates | submit-templates [names…] | sync-templates | switch on|off | alert-numbers <n1,n2> | justdial-senders <ID1,ID2> | test-template <name> <to> [params…]`;

const print = (label: string, value: unknown) => console.log(`\n${label}\n${JSON.stringify(value, null, 2)}`);

const main = async () => {
  const [command, arg] = process.argv.slice(2);
  if (!command) {
    console.log(USAGE);
    return;
  }

  // Settings live in MongoDB, so every command needs the DB.
  await connectDB();

  switch (command) {
    case 'status':
      print('WhatsApp status', await getWhatsAppHealth());
      break;
    case 'request-code': {
      const method = (arg || 'SMS').toUpperCase();
      if (method !== 'SMS' && method !== 'VOICE') throw new Error('Method must be SMS or VOICE');
      print('request_code', await requestVerificationCode(method));
      console.log('\nThe 6-digit code goes to the SIM in the forwarder phone. Next: verify-code <code>');
      break;
    }
    case 'verify-code':
      print('verify_code', await verifyCode(arg));
      console.log('\nNext: WHATSAPP_PIN=<your 6-digit PIN> node dist/scripts/whatsappSetup.js register');
      break;
    case 'register': {
      // Read from env so it doesn't land in shell history as an argument.
      const pin = process.env.WHATSAPP_PIN || '';
      print('register', await registerNumber(pin));
      console.log('\nNext: subscribe-app, then status');
      break;
    }
    case 'subscribe-app':
      print('subscribed_apps', await subscribeAppToWaba());
      break;
    case 'seed-templates':
      console.log(`Seeded ${await seedTemplates()} new template definition(s).`);
      break;
    case 'submit-templates': {
      // Optional names: `submit-templates website_enquiry_generic staff_new_enquiry_alert`.
      const names = process.argv.slice(3).flatMap((a) => a.split(',')).map((s) => s.trim()).filter(Boolean);
      await seedTemplates();
      // Sync first, so templates that already exist at Meta (e.g. made by
      // hand in WhatsApp Manager) are marked with their real status and are
      // never submitted a second time.
      print('sync', await syncTemplates());
      const unknown = names.filter((n) => !TEMPLATE_DEFINITIONS.some((d) => d.name === n));
      if (unknown.length) throw new Error(`Unknown template name(s): ${unknown.join(', ')}`);
      const pending = await WhatsAppTemplate.find({
        status: { $in: ['LOCAL', 'REJECTED'] },
        ...(names.length ? { name: { $in: names } } : {}),
      });
      for (const t of pending) {
        try {
          const r = await submitTemplate(t.name);
          console.log(`✔ ${t.name}: ${r.status}${r.category ? ` (${r.category})` : ''}`);
        } catch (error: any) {
          console.log(`✘ ${t.name}: ${error.message}`);
        }
      }
      if (!pending.length) console.log('Nothing to submit: every (selected) template is already at Meta.');
      break;
    }
    case 'sync-templates':
      await seedTemplates();
      print('sync', await syncTemplates());
      print('templates', await WhatsAppTemplate.find().select('name language status category rejectedReason -_id').lean());
      break;
    case 'switch': {
      if (arg !== 'on' && arg !== 'off') throw new Error('Usage: switch on|off');
      await getWhatsAppSettings();
      await WhatsAppSettings.updateOne({ key: 'default' }, { $set: { enabled: arg === 'on' } });
      console.log(`WhatsApp sending is now ${arg.toUpperCase()}.`);
      break;
    }
    case 'alert-numbers': {
      const numbers = String(arg || '')
        .split(',')
        .map((n) => n.replace(/\D/g, ''))
        .filter(Boolean);
      if (!numbers.length || numbers.some((n) => !/^\d{11,15}$/.test(n))) {
        throw new Error('Give digits with country code, comma-separated, e.g. 918766367815');
      }
      await getWhatsAppSettings();
      await WhatsAppSettings.updateOne({ key: 'default' }, { $set: { adminAlertNumbers: numbers } });
      console.log(`New-enquiry alerts will go to: ${numbers.join(', ')}`);
      break;
    }
    case 'justdial-senders': {
      // The sender ID shown on the forwarder phone for Justdial lead SMS.
      const senders = String(arg || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!senders.length || senders.some((s) => !/^[A-Za-z0-9-]{3,40}$/.test(s))) {
        throw new Error('Give the sender ID(s) exactly as shown on the phone, comma-separated, e.g. JD-JUSTDL');
      }
      await getWhatsAppSettings();
      await WhatsAppSettings.updateOne({ key: 'default' }, { $set: { justdialSmsSenders: senders } });
      console.log(`Justdial SMS accepted from: ${senders.join(', ')} (any "XX-" prefix is ignored when matching)`);
      break;
    }
    case 'test-template': {
      const [, name, to, ...params] = process.argv.slice(2);
      if (!name || !to) throw new Error('Usage: test-template <template-name> <your-number> [param1] [param2]');
      print('result', await sendTemplateMessage({ to, templateName: name, bodyParams: params }));
      break;
    }
    default:
      console.log(USAGE);
  }
};

main()
  .catch((error) => {
    console.error(`\n✘ ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
