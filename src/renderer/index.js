import MailWorkbench from './components/MailWorkbench.vue';
import { setPluginContext } from './api';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-mail',
    label: 'Mail',
    subtitle: '收发邮件',
    icon: '✉️',
    order: 35,
    component: MailWorkbench
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-mail.open',
      label: 'Mail: 打开邮箱工作台',
      run: () => {
        ctx.panels.activateGlobal('mir-mail');
      }
    });
  }

  ctx.logger.info('mir-mail renderer plugin activated');
}

export function deactivate() {
  setPluginContext(null);
}
