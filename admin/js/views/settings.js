/* Account, security and session settings. */
import * as auth from '../auth.js';
import { CONFIG } from '../config.js';
import { h, append, icon, fmtDateTime, confirmDialog, busy, ROLE_LABEL } from '../ui.js';

export async function render(view, { me }) {
  const session = auth.getSession();
  append(view, 
    h('header', { class: 'page-head' }, h('div', {}, h('h1', { class: 'page-title' }, 'Innstillinger'))),
    h('div', { class: 'settings' },
      h('section', { class: 'panel' },
        h('h2', {}, 'Konto'),
        h('dl', { class: 'deflist' },
          h('dt', {}, 'Navn'), h('dd', {}, me.display_name || '—'),
          h('dt', {}, 'Google-konto'), h('dd', {}, me.email),
          h('dt', {}, 'Rolle'), h('dd', {}, ROLE_LABEL[me.role]),
          h('dt', {}, 'Forrige innlogging'), h('dd', {}, me.last_login_at ? fmtDateTime(me.last_login_at) : '—')),
        h('p', { class: 'hint' }, 'Navn og rolle endres av en administrator. Passord og totrinnsbekreftelse styres i Google-kontoen din.')),
      h('section', { class: 'panel' },
        h('h2', {}, 'Sikkerhet og økter'),
        h('dl', { class: 'deflist' },
          h('dt', {}, 'Denne økten'), h('dd', {}, 'Fornyes automatisk mens du er aktiv',
            session?.expires_at ? h('span', { class: 'block muted' }, `Nåværende nøkkel gjelder til ${fmtDateTime(session.expires_at)}`) : null),
          h('dt', {}, 'Automatisk utlogging'), h('dd', {}, `Etter ${CONFIG.idleMinutes} minutter uten aktivitet, og når fanen lukkes`)),
        h('div', { class: 'button-row' },
          h('button', { class: 'btn', type: 'button', onclick: (e) => busy(e.currentTarget, () => auth.signOut()) }, icon('logout', 16), 'Logg ut'),
          h('button', { class: 'btn btn--ghost btn--danger-text', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
            if (await confirmDialog({ title: 'Logge ut overalt?', message: 'Du logges ut på alle datamaskiner og telefoner der du er innlogget i adminpanelet.', confirmLabel: 'Logg ut overalt', danger: true })) {
              await auth.signOut({ everywhere: true });
            }
          }) }, 'Logg ut på alle enheter')),
        h('p', { class: 'hint' }, 'Bruker du en delt datamaskin? Logg alltid ut når du er ferdig.')),
      h('section', { class: 'panel panel--quiet' },
        h('h2', {}, 'Personvern'),
        h('p', {}, 'Adminpanelet er kun for innhold på nettsiden og åpningstider. Legg aldri inn pasientopplysninger, diagnoser eller annen helseinformasjon om enkeltpersoner – heller ikke i bilder.'))));
}
