/* ==========================================================================
   Employees and access. Rules (enforced by the database):
     * administrators add/remove/edit editors
     * superusers manage everyone and are the only ones who can grant superuser
     * nobody changes their own role or removes themselves
     * a superuser must be given another role before access can be removed
   ========================================================================== */
import { api } from '../api.js';
import { h, append, icon, clear, toast, dialog, confirmDialog, busy, fmtRelative, fmtDate, ROLE_LABEL } from '../ui.js';

const ROLE_HELP = {
  editor: 'Skriver, oversetter og publiserer kunngjøringer og endrer kalenderen.',
  administrator: 'Som redaktør, og kan i tillegg slette kunngjøringer, legge til og fjerne redaktører og se aktivitetsloggen.',
  superuser: 'Full tilgang, inkludert å gi administrator- og superbrukertilgang.',
};

export async function render(view, ctx) {
  const { me } = ctx;
  const assignable = me.role === 'superuser' ? ['editor', 'administrator', 'superuser'] : ['editor'];
  const host = h('div');

  async function draw() {
    const people = await api.get('/staff?select=id,email,display_name,role,created_at,last_login_at&order=role.desc,display_name.asc.nullslast,email');
    clear(host).append(h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Navn'), h('th', {}, 'Rolle'), h('th', {}, 'Sist innlogget'), h('th', { class: 'sr-only' }, 'Handlinger'))),
      h('tbody', {}, people.map((p) => {
        const self = p.id === me.id;
        const canEdit = !self && (me.role === 'superuser' || (me.role === 'administrator' && p.role === 'editor'));
        const canRemove = canEdit && p.role !== 'superuser';
        return h('tr', {},
          h('td', {}, h('strong', { class: 'block' }, p.display_name || '—', self ? h('span', { class: 'chip chip--draft chip--inline' }, 'Deg') : null),
            h('span', { class: 'muted' }, p.email)),
          h('td', {}, h('span', { class: `chip chip--role-${p.role}` }, p.role === 'superuser' ? icon('lock', 13) : null, ROLE_LABEL[p.role])),
          h('td', { class: 'muted nowrap' }, p.last_login_at ? fmtRelative(p.last_login_at) : 'Aldri', h('span', { class: 'block' }, `Lagt til ${fmtDate(p.created_at)}`)),
          h('td', { class: 'table__actions' },
            canEdit ? h('button', { class: 'btn btn--small btn--ghost', type: 'button', onclick: () => edit(p) }, 'Endre') : null,
            canRemove ? h('button', { class: 'btn btn--small btn--ghost btn--danger-text', type: 'button', onclick: (e) => busy(e.currentTarget, async () => {
              if (!(await confirmDialog({ title: 'Fjerne tilgang?', message: `${p.display_name || p.email} blir logget ut overalt og kan ikke logge inn igjen før noen gir ny tilgang.`, confirmLabel: 'Fjern tilgang', danger: true }))) return;
              await api.rpc('staff_remove', { p_id: p.id }); toast('Tilgangen er fjernet.', 'success'); await draw();
            }) }, 'Fjern') : null,
            p.role === 'superuser' && !self && me.role === 'superuser' ? h('span', { class: 'hint', title: 'Superbrukere må få en annen rolle før tilgangen kan fjernes.' }, 'Beskyttet') : null));
      })))));
  }

  function roleSelect(current) {
    const sel = h('select', { class: 'input', id: 'staff-role' }, assignable.map((r) => h('option', { value: r, selected: r === current }, ROLE_LABEL[r])));
    const help = h('p', { class: 'hint' }, ROLE_HELP[current]);
    sel.addEventListener('change', () => { help.textContent = ROLE_HELP[sel.value]; });
    return { sel, help };
  }

  async function edit(p) {
    const name = h('input', { class: 'input', id: 'staff-name', maxlength: '100', value: p.display_name || '' });
    const { sel, help } = roleSelect(p.role);
    await dialog({ title: `Endre ${p.display_name || p.email}`, body: (close) => h('form', { class: 'stack', onsubmit: (e) => e.preventDefault() },
      h('div', { class: 'field' }, h('label', { for: 'staff-name' }, 'Navn'), name),
      h('div', { class: 'field' }, h('label', { for: 'staff-role' }, 'Rolle'), sel, help),
      h('div', { class: 'modal__actions modal__actions--inline' },
        h('button', { class: 'btn', type: 'button', onclick: () => close(null) }, 'Avbryt'),
        h('button', { class: 'btn btn--primary', type: 'submit', onclick: (e) => busy(e.currentTarget, async () => {
          if (sel.value === 'superuser' && p.role !== 'superuser'
              && !(await confirmDialog({ title: 'Gi superbrukertilgang?', message: `${p.display_name || p.email} får full tilgang til alt, inkludert å styre andres tilgang.`, confirmLabel: 'Gi tilgang' }))) return;
          await api.rpc('staff_update', { p_id: p.id, p_role: sel.value, p_display_name: name.value.trim() });
          toast('Lagret.', 'success'); close(true); await draw();
        }) }, 'Lagre'))) });
  }

  async function add() {
    const email = h('input', { class: 'input', id: 'staff-email', type: 'email', required: true, autocomplete: 'off', placeholder: 'navn@gmail.com' });
    const name = h('input', { class: 'input', id: 'staff-name', maxlength: '100', placeholder: 'Fornavn Etternavn' });
    const { sel, help } = roleSelect('editor');
    await dialog({ title: 'Legg til ansatt', body: (close) => h('form', { class: 'stack', onsubmit: (e) => e.preventDefault() },
      h('div', { class: 'field' }, h('label', { for: 'staff-email' }, 'Google-konto (e-post)'), email,
        h('p', { class: 'hint' }, 'Må være nøyaktig den Google-kontoen personen logger inn med.')),
      h('div', { class: 'field' }, h('label', { for: 'staff-name' }, 'Navn'), name),
      h('div', { class: 'field' }, h('label', { for: 'staff-role' }, 'Rolle'), sel, help),
      h('div', { class: 'modal__actions modal__actions--inline' },
        h('button', { class: 'btn', type: 'button', onclick: () => close(null) }, 'Avbryt'),
        h('button', { class: 'btn btn--primary', type: 'submit', onclick: (e) => busy(e.currentTarget, async () => {
          if (!email.checkValidity() || !email.value.trim()) { email.reportValidity(); return; }
          await api.rpc('staff_add', { p_email: email.value.trim(), p_role: sel.value, p_display_name: name.value.trim() });
          toast('Tilgang gitt. Personen kan nå logge inn med Google.', 'success'); close(true); await draw();
        }) }, 'Gi tilgang'))) });
  }

  await draw();
  append(view, 
    h('header', { class: 'page-head' },
      h('div', {}, h('h1', { class: 'page-title' }, 'Ansatte'),
        h('p', { class: 'page-sub' }, 'Bare personer på denne listen kan logge inn. Fjernet tilgang gjelder med en gang.')),
      h('button', { class: 'btn btn--primary', type: 'button', onclick: add }, icon('plus', 16), 'Legg til ansatt')),
    host,
    h('section', { class: 'roles' }, Object.entries(ROLE_HELP).map(([role, text]) =>
      h('div', { class: 'roles__item' }, h('strong', {}, ROLE_LABEL[role]), h('p', { class: 'muted' }, text)))));
}
