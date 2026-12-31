/**
 * Scripts the app runs inside the Chrome tab. Each is a string evaluated in
 * the page; they share nothing with the app's own code.
 */

/**
 * The submit guard, installed in every document the followed tab loads. A
 * form submit that happens within a moment of the app's own click or key
 * press is blocked, unless an approved submit opened the gate, or the button
 * that sent it only moves a multi-page form along (Next, Continue, Review).
 * The user's own clicks never set `acting`, so they are never blocked.
 */
export const GUARD_SCRIPT = `(() => {
  if (window.__jobappGuard) return;
  const guard = { until: 0, acting: 0, blocked: 0, blockedLabel: '' };
  Object.defineProperty(window, '__jobappGuard', { value: guard, writable: false, configurable: false });
  const isStep = el => /^(next|continue|review|save and continue|proceed)\\b/i.test(
    ((el && (el.innerText || el.value || el.getAttribute('aria-label'))) || '').trim());
  const isBlocked = submitter => {
    const now = Date.now();
    return now < guard.acting && now >= guard.until && !isStep(submitter);
  };
  window.addEventListener('submit', event => {
    if (!isBlocked(event.submitter)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    guard.blocked = Date.now();
    guard.blockedLabel = ((event.submitter && (event.submitter.innerText || event.submitter.value)) || 'a form').trim().slice(0, 60);
  }, true);
  for (const name of ['submit', 'requestSubmit']) {
    const original = HTMLFormElement.prototype[name];
    if (!original) continue;
    HTMLFormElement.prototype[name] = function (...args) {
      if (isBlocked(args[0])) { guard.blocked = Date.now(); guard.blockedLabel = 'a form'; return; }
      return original.apply(this, args);
    };
  }
})();`

/** Finds what draws a field as a dropdown: a styled one wraps a tiny input in a box that shows its choice. */
const SHELL_OF = `const shellOf = el => {
    // The box drawn as the dropdown holds the input, and often shares its class names: looked for from the input's parent up.
    const up = el.tagName === 'INPUT' ? el.parentElement : el;
    const around = up && (up.closest('[class*="control"], [class*="Control"]') || up.closest('[class*="select__"], [class*="selection"], [class*="Select"]'));
    return around && around.getBoundingClientRect().height <= 120 ? around : el;
  };`

/**
 * Tells the radio buttons of one question apart. Sites label them in many
 * ways, and LinkedIn labels each button, or a wrapper drawn around it, with
 * the question, and writes Yes or No beside it: a source of words counts
 * only when it gives every button its own. What all of them share is the
 * question. Needs `clean`; holds no backslash, so any script can take it.
 */
const CHOICE_OF = `
  // A wrapper drawn as a button around the real one: the real one is read.
  const isWrapper = el => el.tagName !== 'INPUT' && ['radio', 'checkbox', 'switch'].includes(el.getAttribute('role')) && !!el.querySelector('input[type="radio"], input[type="checkbox"]');
  const wrapperOf = el => { const up = el.parentElement && el.parentElement.closest('[role="radio"], [role="checkbox"], [role="switch"]'); return up && isWrapper(up) ? up : null; };
  const wrapperLabel = el => { const up = wrapperOf(el); return up ? up.getAttribute('aria-label') || '' : ''; };
  const groupOfChoice = el => el.closest('fieldset, [role="radiogroup"], [role="group"]');
  const choicesOf = el => {
    const name = el.getAttribute('name');
    const around = name ? el.closest('form, dialog, [role="dialog"]') || document : groupOfChoice(el) || el.parentElement;
    const all = [...around.querySelectorAll('input[type="radio"], [role="radio"]')].filter(one => !isWrapper(one) && (!name || one.getAttribute('name') === name));
    return all.includes(el) ? all : [el];
  };
  const idsOf = el => (el.getAttribute('aria-labelledby') || '').split(' ').filter(Boolean);
  const textAt = ids => ids.map(id => document.getElementById(id)).filter(Boolean).map(node => node.innerText).join(' ');
  // What every button points at is the question; what only one points at is its choice.
  const sharedIds = all => all.length < 2 ? [] : idsOf(all[0]).filter(id => all.every(one => idsOf(one).includes(id)));
  const wordsBy = {
    aria: el => el.getAttribute('aria-label'),
    labelled: (el, all) => textAt(idsOf(el).filter(id => !sharedIds(all).includes(id))),
    label: el => { const own = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); return own && own.innerText; },
    wrap: el => { const own = el.closest('label'); return own && own.innerText; },
    wrapper: wrapperLabel,
    // What sits beside the button: the widest box that holds no other button of the question.
    box: (el, all) => {
      let box = el;
      for (let i = 0; i < 5 && box.parentElement && !all.some(one => one !== el && box.parentElement.contains(one)); i++) {
        if (all.length === 1 && (box.parentElement.innerText || '').length > 200) break;
        box = box.parentElement;
      }
      return box.innerText;
    },
    value: el => el.value === 'on' ? '' : el.value,
  };
  const choiceOf = el => {
    const all = choicesOf(el);
    for (const words of Object.values(wordsBy)) {
      const texts = all.map(one => clean(words(one, all)));
      if (texts.every(Boolean) && new Set(texts).size === all.length) return texts[all.indexOf(el)].slice(0, 300);
    }
    return '';
  };
  const questionOf = el => {
    const all = choicesOf(el);
    const set = groupOfChoice(el);
    const legend = set && set.querySelector('legend');
    if (legend && clean(legend.innerText)) return clean(legend.innerText);
    const shared = clean(textAt(sharedIds(all)));
    if (shared) return shared;
    if (all.length < 2) return '';
    for (const words of [one => one.getAttribute('aria-label'), wrapperLabel]) {
      const said = all.map(one => clean(words(one)));
      if (said[0] && new Set(said).size === 1) return said[0];
    }
    return '';
  };`

export type ReadScope = 'auto' | 'page'

/**
 * Reads the tab: its URL, title, the text of the part that matters, and a
 * numbered list of what can be clicked or typed into there. An open dialog is
 * read on its own, since forms such as Easy Apply live in one; otherwise the
 * page's main region; `page` reads everything. Each listed element is tagged
 * with its number so the other tools find it again.
 */
export const readScript = (scope: ReadScope, maxChars: number, maxElements: number): string => `(() => {
  const isShown = el => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const clean = text => (text || '').replace(/\\s+/g, ' ').trim();
  ${SHELL_OF}
  const pick = () => {
    if (${JSON.stringify(scope)} === 'page') return { root: document.body, name: 'whole page' };
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')].filter(isShown);
    if (dialogs.length) return { root: dialogs[dialogs.length - 1], name: 'open dialog' };
    const main = [...document.querySelectorAll('main, [role="main"]')].find(isShown);
    return main ? { root: main, name: 'main region' } : { root: document.body, name: 'whole page' };
  };
  const { root, name } = pick();
  ${CHOICE_OF}
  const isRadio = el => el.type === 'radio' || el.getAttribute('role') === 'radio';
  const labelOf = el => {
    // A choice by its own words, then the question it answers.
    const choice = isRadio(el) ? choiceOf(el) : '';
    if (choice) {
      const question = questionOf(el);
      return choice.slice(0, 100) + (question && question !== choice ? ' (in: ' + question.slice(0, 120) + ')' : '');
    }
    const byFor = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
    const byAria = el.getAttribute('aria-labelledby');
    const aria = byAria ? byAria.split(' ').map(id => document.getElementById(id)).filter(Boolean).map(n => n.innerText).join(' ') : '';
    const wrap = el.closest('label');
    const legend = (el.type === 'radio' || el.type === 'checkbox') ? el.closest('fieldset')?.querySelector('legend')?.innerText : '';
    return clean(el.getAttribute('aria-label') || aria || (byFor && byFor.innerText) || (wrap && wrap.innerText) ||
      wrapperLabel(el) || el.getAttribute('placeholder') || el.getAttribute('name') || el.innerText || el.value || el.getAttribute('title') || '').slice(0, 100)
      + (legend ? ' (in: ' + clean(legend).slice(0, 80) + ')' : '');
  };
  document.querySelectorAll('[data-jobapp-ref]').forEach(el => el.removeAttribute('data-jobapp-ref'));
  // Sites often hide a radio or checkbox and show its label instead: list it when its label shows.
  const labelShown = el => {
    const label = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label');
    return !!label && isShown(label);
  };
  // An open dropdown often draws its list at the end of the page, outside the part being read.
  const lists = [...document.querySelectorAll('[role="listbox"], [role="menu"]')].filter(list => !root.contains(list) && isShown(list));
  const found = [root, ...lists].flatMap(part => [...part.querySelectorAll(
    'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="combobox"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="menuitem"], [contenteditable="true"]'
  )]).filter(el => !(isWrapper(el) && [...el.querySelectorAll('input')].some(one => isShown(one) || labelShown(one)))).filter(el => isShown(el) || (el.tagName === 'INPUT' && (el.type === 'file' || ((el.type === 'radio' || el.type === 'checkbox') && labelShown(el)))))
    .slice(0, ${maxElements});
  const elements = found.map((el, i) => {
    const ref = i + 1;
    el.setAttribute('data-jobapp-ref', String(ref));
    const tag = el.tagName.toLowerCase();
    // A styled dropdown is often a text input underneath: said to be what it is, since typing alone picks nothing.
    const isDropdown = tag !== 'select' && (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list' || el.getAttribute('aria-haspopup') === 'listbox');
    const type = isDropdown ? 'dropdown' : el.getAttribute('type') || el.getAttribute('role') || '';
    let line = '[' + ref + '] ' + tag + (type ? '(' + type + ')' : '') + ' "' + labelOf(el) + '"';
    if (el.required || el.getAttribute('aria-required') === 'true') line += ' required';
    if (isDropdown && !el.value) {
      const shell = shellOf(el);
      const shows = shell === el && tag === 'input' ? '' : clean(shell.innerText);
      line += ' (now: ' + (shows.slice(0, 80) || 'nothing picked') + ')';
    }
    if (tag === 'a') line += ' -> ' + el.href.slice(0, 200);
    if (tag === 'select') {
      const options = [...el.options].map(o => clean(o.text)).filter(Boolean);
      line += ' options: ' + options.slice(0, 12).join(' | ') + (options.length > 12 ? ' | ... ' + (options.length - 12) + ' more' : '') + ' (now: ' + clean(el.options[el.selectedIndex]?.text) + ')';
    }
    else if (tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'submit', 'button', 'file', 'hidden'].includes(el.type))) {
      if (el.value) line += el.type === 'password' || el.hasAttribute('data-jobapp-secret') ? ' value: (hidden)' : ' value: "' + clean(el.value).slice(0, 80) + '"';
    }
    if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' [checked]' : ' [not checked]';
    else if (['checkbox', 'radio', 'switch'].includes(el.getAttribute('role'))) line += el.getAttribute('aria-checked') === 'true' ? ' [checked]' : ' [not checked]';
    if (el.disabled) line += ' [disabled]';
    return line;
  });
  // A long select's options would fill the text: the element list carries them instead.
  let all = root.innerText || '';
  for (const select of root.querySelectorAll('select')) {
    const options = select.innerText;
    if (options && options.length > 200) all = all.replace(options, '[options: see the element list]');
  }
  return {
    url: location.href,
    title: document.title,
    scope: name,
    text: all.replace(/\\n{3,}/g, '\\n\\n').slice(0, ${maxChars}),
    isCut: all.length > ${maxChars},
    elements,
  };
})()`

/** Words on a control that would send something; `refuse` adds the flow's own, such as apply in a hunt. */
export const clickScript = (ref: number, refuse: string): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  const words = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const isStep = /^(next|continue|review|save and continue|proceed)\\b/i.test(words);
  const isSubmitButton = el.tagName === 'BUTTON' && (el.getAttribute('type') || 'submit') === 'submit' && el.form && !isStep;
  const isSubmitInput = el.tagName === 'INPUT' && ['submit', 'image'].includes(el.type) && !isStep;
  if (isSubmitButton || isSubmitInput || new RegExp(${JSON.stringify(refuse)}, 'i').test(words)) {
    return { refused: 'Element ${ref} ("' + words.slice(0, 40) + '") would send something. That is not allowed with click here.' };
  }
  // Sites hide a radio or checkbox and draw its label instead: the label is what takes the click.
  let target = el;
  const own = el.getBoundingClientRect();
  if (el.tagName === 'INPUT' && ['radio', 'checkbox'].includes(el.type) && (own.width < 6 || own.height < 6 || getComputedStyle(el).opacity === '0')) {
    target = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label') || el;
  }
  target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const box = target.getBoundingClientRect();
  return { x: box.left + (target === el ? box.width / 2 : Math.min(box.width / 2, 12)), y: box.top + box.height / 2 };
})()`

/** Finds element `ref` and answers its centre, for a click the app itself decided on. */
export const pointScript = (ref: number): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
})()`

export type FieldKind = 'text' | 'combobox' | 'select' | 'radio' | 'checkbox' | 'file' | 'button' | 'other'

/**
 * What kind of field element `ref` is, whether it is ticked, and where to
 * click to change it: a hidden radio or checkbox is clicked through its label.
 */
export const fieldScript = (ref: number): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  const tag = el.tagName;
  const type = (el.getAttribute('type') || '').toLowerCase();
  const role = el.getAttribute('role') || '';
  const kind = tag === 'SELECT' ? 'select'
    : type === 'file' ? 'file'
    : type === 'radio' || role === 'radio' ? 'radio'
    : type === 'checkbox' || role === 'checkbox' || role === 'switch' ? 'checkbox'
    : role === 'combobox' || el.getAttribute('aria-autocomplete') === 'list' ? 'combobox'
    : tag === 'TEXTAREA' || el.isContentEditable || (tag === 'INPUT' && !['submit', 'button', 'image', 'reset', 'hidden'].includes(type)) ? 'text'
    : tag === 'BUTTON' || role === 'button' ? 'button' : 'other';
  const checked = el.checked === true || el.getAttribute('aria-checked') === 'true';
  let target = el;
  const box = el.getBoundingClientRect();
  if ((kind === 'radio' || kind === 'checkbox') && (box.width < 6 || box.height < 6 || getComputedStyle(el).opacity === '0')) {
    target = (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label') || el;
  }
  target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const at = target.getBoundingClientRect();
  return { kind, checked, x: at.left + Math.min(at.width / 2, 12), y: at.top + at.height / 2 };
})()`

/** A dropdown or a field that suggests, before it is opened: where to click it, and whether it takes typing. */
export type Dropdown = { x?: number; y?: number; canType?: boolean; isNative?: boolean; error?: string }

const SHELL = `${SHELL_OF}
  const shell = shellOf(el);`

export const dropdownScript = (ref: number): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  if (el.tagName === 'SELECT') return { isNative: true };
  ${SHELL}
  const target = el.getBoundingClientRect().width < 30 ? shell : el;
  target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const box = target.getBoundingClientRect();
  if (!box.width || !box.height) return { error: 'Element ${ref} has no position on screen.' };
  const canType = el.isContentEditable || el.tagName === 'TEXTAREA'
    || (el.tagName === 'INPUT' && !el.readOnly && !['submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'hidden', 'password'].includes(el.type));
  return { x: box.left + Math.min(box.width / 2, 60), y: box.top + box.height / 2, canType };
})()`

/**
 * The choices an open dropdown shows for element `ref`, in order, each tagged
 * so the app can click it: from the list the field names as its own, else a
 * list open right beside it. Empty while none shows.
 */
export const optionsScript = (ref: number): string => String.raw`(() => {
  document.querySelectorAll('[data-jobapp-option]').forEach(one => one.removeAttribute('data-jobapp-option'));
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return [];
  const isShown = one => { const b = one.getBoundingClientRect(); const s = getComputedStyle(one); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const words = one => (one.innerText || '').replace(/\s+/g, ' ').trim();
  ${SHELL}
  const holders = [el, shell, el.closest('[role="combobox"]')].filter(Boolean);
  const own = holders.flatMap(one => ['aria-controls', 'aria-owns'].flatMap(name => (one.getAttribute(name) || '').split(/\s+/))).filter(Boolean).map(id => document.getElementById(id)).filter(one => one && isShown(one));
  const LISTS = '[role="listbox"], [role="menu"], [class*="menu-list"], [class*="MenuList"], [class*="dropdown-results"], [class*="dropdown-menu"], [class*="suggestion"], [class*="autocomplete"] ul, .pac-container';
  const field = shell.getBoundingClientRect();
  const isBeside = list => {
    const b = list.getBoundingClientRect();
    const gap = Math.max(b.top - field.bottom, field.top - b.bottom);
    return gap < 80 && b.left < field.right + 20 && b.right > field.left - 20;
  };
  // A list another field names as its own is that field's, however close it sits.
  const isAnothers = list => { const named = [list, ...list.querySelectorAll('[id]')].map(one => one.id).filter(Boolean); return [...document.querySelectorAll('[aria-controls], [aria-owns]')].some(one => !holders.includes(one) && !shell.contains(one) && !list.contains(one) && ['aria-controls', 'aria-owns'].some(name => (one.getAttribute(name) || '').split(/\s+/).some(id => named.includes(id)))); };
  const near = [...document.querySelectorAll(LISTS)].filter(list => isShown(list) && !list.contains(el) && isBeside(list) && !isAnothers(list));
  for (const list of own.length ? [...own, ...near] : near) {
    const marked = [...list.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"]')];
    const loose = marked.length ? marked : [...list.querySelectorAll('li, .pac-item, [class*="option"], [class*="result"], [class*="item"]')];
    const options = loose.filter(one => isShown(one) && words(one) && one.getAttribute('aria-disabled') !== 'true' && !loose.some(other => other !== one && one.contains(other)))
      .filter(one => !/^(no (options|results|matches)|loading|searching|type to)/i.test(words(one)));
    if (options.length) return options.slice(0, 400).map((one, i) => { one.setAttribute('data-jobapp-option', String(i)); return words(one).slice(0, 200); });
  }
  return [];
})()`

/** Where to click choice `index` from the last reading of an open dropdown. */
export const optionPointScript = (index: number): string => `(() => {
  const one = document.querySelector('[data-jobapp-option="${index}"]');
  if (!one) return { error: 'The list closed before the choice was clicked.' };
  one.scrollIntoView({ behavior: 'instant', block: 'nearest' });
  const box = one.getBoundingClientRect();
  return { x: box.left + Math.min(box.width / 2, 80), y: box.top + box.height / 2 };
})()`

/** Presses choice `index` through the page itself, for a list that a mouse click passes through. */
export const optionPressScript = (index: number): string => `(() => {
  const one = document.querySelector('[data-jobapp-option="${index}"]');
  if (!one) return false;
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    one.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
  }
  return true;
})()`

/** What dropdown `ref` shows as its choice now: the field's own text, or the words drawn beside its empty input. */
export const dropdownShowsScript = (ref: number): string => String.raw`(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return null;
  ${SHELL}
  return ((el.value || '') + ' ' + (shell.innerText || el.innerText || '')).replace(/\s+/g, ' ').trim().slice(0, 400);
})()`

/** Leaves the field with focus, so a list that is still open closes. Escape would close a dialog around it too. */
export const BLUR_SCRIPT = `(() => { const el = document.activeElement; if (el && el !== document.body) el.blur(); })()`

/** Focuses text field `ref` and selects what it holds, so typing replaces it. */
export const focusScript = (ref: number): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  const isField = el.tagName === 'TEXTAREA' || el.isContentEditable ||
    (el.tagName === 'INPUT' && !['submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'hidden'].includes(el.type));
  if (!isField) return { error: 'Element ${ref} is not a text field.' };
  if (el.type === 'password' || el.hasAttribute('data-jobapp-secret')) return { error: 'Element ${ref} is a password field. Never type into one yourself.' };
  const isDropdown = el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list';
  el.scrollIntoView({ behavior: 'instant', block: 'center' });
  el.focus();
  if (typeof el.select === 'function') el.select();
  else document.execCommand('selectAll');
  return { ok: true, isDropdown };
})()`

/** Picks an option in select `ref` by its text or value, as a person choosing it would. */
export const chooseScript = (ref: number, option: string): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  if (el.tagName !== 'SELECT') return { error: 'Element ${ref} is not a select. For a custom dropdown, click it, read the page, then click the option.' };
  const wanted = ${JSON.stringify(option)}.trim().toLowerCase();
  const options = [...el.options];
  const match = options.find(o => o.text.trim().toLowerCase() === wanted || o.value.toLowerCase() === wanted)
    || options.find(o => o.text.trim().toLowerCase().includes(wanted));
  if (!match) return { error: 'No option like "' + ${JSON.stringify(option)} + '". Options: ' + options.map(o => o.text.trim()).join(' | ') };
  el.value = match.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { chosen: match.text.trim() };
})()`

/**
 * Finds the file field to upload into: element `ref` when given, else the
 * first file input in an open dialog or the main region, hidden ones too,
 * since sites often hide the real input behind a styled button. Tags it so
 * the app can set its files.
 */
export const fileInputScript = (ref: number | null): string => `(() => {
  document.querySelectorAll('[data-jobapp-upload]').forEach(el => el.removeAttribute('data-jobapp-upload'));
  let el = ${ref === null ? 'null' : `document.querySelector('[data-jobapp-ref="${ref}"]')`};
  if (el && !(el.tagName === 'INPUT' && el.type === 'file')) el = el.querySelector('input[type="file"]') || el.closest('label, div')?.querySelector('input[type="file"]');
  if (!el) {
    const dialogs = [...document.querySelectorAll('[role="dialog"], dialog[open], [aria-modal="true"]')];
    const scope = dialogs[dialogs.length - 1] || document.querySelector('main, [role="main"]') || document.body;
    el = scope.querySelector('input[type="file"]') || document.querySelector('input[type="file"]');
  }
  if (!el) return { error: 'There is no file field on this page. Read the page again, or click the upload button first.' };
  el.setAttribute('data-jobapp-upload', '1');
  return { accept: el.getAttribute('accept') || '', name: el.getAttribute('name') || '' };
})()`

/** A field of the form on the page, as FORM_SCRIPT reads it. */
export type PageField = {
  key: string
  label: string
  kind: 'text' | 'longtext' | 'select' | 'radio' | 'checkbox' | 'combobox' | 'file'
  options: string[] | null
  value: string
  isRequired: boolean
  isReadOnly: boolean
}

/** The form on the page: its fields in the page's order, and the dialog or form they sit in. */
export type PageForm = { url: string; title: string; group: string; fields: PageField[] }

/** What the form scripts share: how a field's words are read, the same way each time. */
const FORM_HELPERS = String.raw`
  const clean = text => (text || '').replace(/\s+/g, ' ').trim();
  // Sites often say a label twice, once for screen readers: "Email Email" is "Email".
  const once = text => { const twice = text.match(/^(.+?)\s+\1$/s); return twice ? twice[1] : text; };
  const textOf = ids => (ids || '').split(' ').map(id => document.getElementById(id)).filter(Boolean).map(node => node.innerText).join(' ');
  const labelFor = el => (el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]')) || el.closest('label');
  const labelOf = el => {
    const label = labelFor(el);
    // A label can run to a page of legal text: its start names the field.
    return once(clean(el.getAttribute('aria-label') || textOf(el.getAttribute('aria-labelledby')) || (label && label.innerText) || wrapperLabel(el) || el.getAttribute('placeholder') || el.getAttribute('title') || '').slice(0, 600)).slice(0, 300);
  };
  ${CHOICE_OF}
  const optionOf = el => once(choiceOf(el)) || labelOf(el) || clean(el.value);
  ${SHELL_OF}
`

/**
 * Reads the application form on the page as data: each field's question, its
 * kind, its choices and what it holds now. Radio buttons that answer one
 * question come as one field. An open dialog is read on its own; otherwise the
 * form with most of the page's fields, or the page's main region. A page with
 * a stray field or two is not a form: it answers no fields. Passwords and
 * search boxes are never read. Each field is tagged with its key, which stays
 * the same from one reading to the next, so the app can find it again.
 */
export const FORM_SCRIPT = String.raw`(() => {
  ${FORM_HELPERS}
  const isShown = el => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const NEVER = ['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search'];
  const isField = el => {
    if (el.closest('[role="search"]')) return false;
    // A styled dropdown keeps a hidden twin for the browser's own check: it is no question of its own.
    if (el.getAttribute('aria-hidden') === 'true' && el.tabIndex < 0) return false;
    const role = el.getAttribute('role') || '';
    // A styled wrapper around a real control: the control itself is read.
    if (el.tagName !== 'INPUT' && ['radio', 'checkbox', 'switch', 'combobox'].includes(role) && el.querySelector('input, textarea, select')) return false;
    if (el.tagName === 'INPUT') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (NEVER.includes(type)) return false;
      // Sites hide the real file input behind a styled button: it counts while what holds it is on the page, not on a step that is hidden.
      if (type === 'file') return getComputedStyle(el).display === 'none' ? !!el.parentElement && el.parentElement.getClientRects().length > 0 : el.getClientRects().length > 0;
      // Sites often hide a radio or checkbox and show its label instead.
      if (type === 'radio' || type === 'checkbox') { const label = labelFor(el); return isShown(el) || (!!label && isShown(label)); }
    }
    return isShown(el);
  };
  const FIELDS = 'input, select, textarea, [contenteditable="true"], [role="combobox"], [role="radio"], [role="checkbox"], [role="switch"]';
  const fieldsIn = root => [...root.querySelectorAll(FIELDS)].filter(isField);
  const pick = () => {
    const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')].filter(isShown);
    const dialog = dialogs[dialogs.length - 1];
    if (dialog && fieldsIn(dialog).length) {
      const heading = dialog.querySelector('h1, h2, h3, [role="heading"]');
      return { root: dialog, min: 1, group: 'dialog:' + clean(dialog.getAttribute('aria-label') || textOf(dialog.getAttribute('aria-labelledby')) || (heading && heading.innerText)).slice(0, 80) };
    }
    const region = [...document.querySelectorAll('main, [role="main"]')].find(isShown) || document.body;
    const inRegion = fieldsIn(region).length;
    const forms = [...document.querySelectorAll('form')].filter(form => isShown(form) && !form.closest('[role="search"]')).map(form => ({ form, count: fieldsIn(form).length })).sort((a, b) => b.count - a.count);
    const best = forms[0];
    // One form holding most of the page's fields is the application; fields spread wider are read from the region.
    if (best && best.count >= 2 && (inRegion < 3 || best.count >= inRegion * 0.6)) {
      return { root: best.form, min: 1, group: 'form:' + (best.form.id || best.form.getAttribute('name') || best.form.getAttribute('action') || '').slice(0, 80) };
    }
    return { root: region, min: 3, group: 'page' };
  };
  const { root, min, group } = pick();

  const groupOf = el => el.closest('fieldset, [role="radiogroup"], [role="group"]');
  const groupLabel = el => {
    const set = groupOf(el);
    if (!set) return '';
    const legend = set.querySelector('legend');
    return once(clean((legend && legend.innerText) || set.getAttribute('aria-label') || textOf(set.getAttribute('aria-labelledby'))).slice(0, 600)).slice(0, 300);
  };
  const kindOf = el => {
    const type = (el.getAttribute('type') || '').toLowerCase();
    const role = el.getAttribute('role') || '';
    if (el.tagName === 'SELECT') return 'select';
    if (type === 'file') return 'file';
    if (type === 'radio' || role === 'radio') return 'radio';
    if (type === 'checkbox' || role === 'checkbox' || role === 'switch') return 'checkbox';
    if (role === 'combobox' || el.getAttribute('aria-autocomplete') === 'list') return 'combobox';
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return 'longtext';
    return 'text';
  };
  const isOn = el => el.checked === true || el.getAttribute('aria-checked') === 'true';
  // The first line of a dropdown that stands for no choice yet.
  const EMPTY = /^(select|choose|please select|pick)\b|^-+$/i;
  const optionsOf = el => [...el.options].map(option => clean(option.text)).filter((text, i) => text && !(i === 0 && EMPTY.test(text))).slice(0, 400);
  const valueOf = (el, kind) => {
    if (kind === 'select') {
      const option = el.options[el.selectedIndex];
      if (!option || !option.value || (el.selectedIndex === 0 && EMPTY.test(clean(option.text)))) return '';
      return clean(option.text);
    }
    if (kind === 'checkbox') return isOn(el) ? 'Yes' : 'No';
    if (kind === 'file') return [...(el.files || [])].map(file => file.name).join(', ');
    if (kind === 'combobox' && el.tagName !== 'INPUT') { const text = clean(el.innerText); return EMPTY.test(text) ? '' : text.slice(0, 300); }
    if (kind === 'combobox' && !el.value) {
      // A styled dropdown shows its choice beside an empty input.
      const shell = shellOf(el);
      const text = shell === el ? '' : clean(shell.innerText);
      return text && text.length <= 120 && !EMPTY.test(text) && text !== clean(el.getAttribute('placeholder')) ? text : '';
    }
    if (el.isContentEditable) return (el.innerText || '').trim();
    return el.value || '';
  };

  const fields = [];
  const radios = new Map();
  for (const el of fieldsIn(root)) {
    const kind = kindOf(el);
    const isRequired = el.required === true || el.getAttribute('aria-required') === 'true';
    const isReadOnly = el.disabled === true || el.readOnly === true || el.getAttribute('aria-disabled') === 'true';
    if (kind === 'radio') {
      const set = groupOf(el);
      const name = el.getAttribute('name');
      const id = name ? 'name:' + name : set || el.parentElement;
      let field = radios.get(id);
      if (!field) {
        field = { els: [], label: groupLabel(el) || once(questionOf(el)) || clean(name), kind, options: [], value: '', isRequired: !!set && set.getAttribute('aria-required') === 'true', isReadOnly: false };
        radios.set(id, field);
        fields.push(field);
      }
      const option = optionOf(el);
      // A saved file to pick has no question of its own.
      if (field.label === clean(name) && /[.](pdf|docx?|rtf)$/i.test(option)) field.label = 'Resume';
      field.els.push(el);
      field.options.push(option);
      if (isOn(el)) field.value = option;
      field.isRequired = field.isRequired || isRequired;
      field.isReadOnly = field.isReadOnly || isReadOnly;
      continue;
    }
    let label = labelOf(el);
    if (kind === 'checkbox') {
      // One of several boxes under a question: the question, then the box.
      const set = groupOf(el);
      const over = groupLabel(el);
      if (set && over && over !== label && set.querySelectorAll('input[type="checkbox"], [role="checkbox"]').length > 1) label = over + ': ' + label;
    }
    if (!label) label = groupLabel(el) || clean(el.getAttribute('name')) || clean(el.id);
    fields.push({ els: [el], label, kind, options: kind === 'select' ? optionsOf(el) : null, value: valueOf(el, kind), isRequired, isReadOnly });
  }

  document.querySelectorAll('[data-jobapp-field]').forEach(el => el.removeAttribute('data-jobapp-field'));
  const used = new Map();
  const out = fields.map(field => {
    const isRequired = field.isRequired || /\*\s*$/.test(field.label);
    const label = field.label.replace(/\s*\*+\s*$/, '').trim() || 'Unnamed field';
    const base = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || field.kind;
    const count = (used.get(base) || 0) + 1;
    used.set(base, count);
    const key = count === 1 ? base : base + '-' + count;
    for (const el of field.els) el.setAttribute('data-jobapp-field', key);
    return { key, label, kind: field.kind, options: field.options, value: field.value.slice(0, 20000), isRequired, isReadOnly: field.isReadOnly };
  });
  return { url: location.href, title: document.title, group, fields: out.length >= min ? out : [] };
})()`

/**
 * Finds the element of form field `key` to set to `value` (for radio buttons,
 * the one with those words) and answers its number for the field tools,
 * giving it one when the last reading gave none.
 */
export const fieldRefScript = (key: string, value: string): string => String.raw`(() => {
  ${FORM_HELPERS}
  const els = [...document.querySelectorAll('[data-jobapp-field]')].filter(el => el.getAttribute('data-jobapp-field') === ${JSON.stringify(key)});
  if (!els.length) return { error: 'That field is not on the page now.' };
  let el = els[0];
  if (el.type === 'radio' || el.getAttribute('role') === 'radio') {
    const wanted = clean(${JSON.stringify(value)}).toLowerCase();
    el = els.find(one => optionOf(one).toLowerCase() === wanted) || els.find(one => optionOf(one).toLowerCase().includes(wanted));
    if (!el) return { error: 'It has no choice with those words.' };
  }
  let ref = Number(el.getAttribute('data-jobapp-ref')) || 0;
  if (!ref) {
    ref = Math.max(9000, ...[...document.querySelectorAll('[data-jobapp-ref]')].map(one => Number(one.getAttribute('data-jobapp-ref')) || 0)) + 1;
    el.setAttribute('data-jobapp-ref', String(ref));
  }
  return { ref };
})()`

/** The form field each numbered element belongs to, by its key; "" for one that is no field, or gone. */
export const fieldKeysScript = (refs: number[]): string =>
  `${JSON.stringify(refs)}.map(ref => { const el = document.querySelector('[data-jobapp-ref="' + ref + '"]'); return (el && el.getAttribute('data-jobapp-field')) || ''; })`

/**
 * Why the browser itself would refuse to send the form that button `ref`
 * submits: the questions of its fields that are required and empty, or hold
 * something the page calls invalid. None for a form the site checks itself,
 * or a button outside any form.
 */
export const invalidScript = (ref: number): string => String.raw`(() => {
  ${FORM_HELPERS}
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  const form = el && (el.form || el.closest('form'));
  if (!form || form.noValidate || form.checkValidity()) return [];
  return [...form.elements].filter(one => one.willValidate && !one.checkValidity()).slice(0, 12)
    .map(one => (labelOf(one) || clean(one.getAttribute('name')) || 'a field') + ': ' + (one.validationMessage || 'not valid'));
})()`

/** Readies password field `ref` for the app's own typing: focused, emptied, and marked so its words are never read back. */
export const passwordFieldScript = (ref: number): string => `(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  if (el.tagName !== 'INPUT' || (el.type !== 'password' && !el.hasAttribute('data-jobapp-secret'))) return { error: 'Element ${ref} is not a password field.' };
  el.setAttribute('data-jobapp-secret', '1');
  el.scrollIntoView({ behavior: 'instant', block: 'center' });
  el.focus();
  el.select();
  return {};
})()`

/**
 * The boxes a code goes in from field `ref` on: one-character boxes, or a row
 * of small fields all alike, which some sites draw without saying each holds
 * one character. A field on its own is one box.
 */
const CODE_BOXES = (ref: number): string => `
  const first = document.querySelector('[data-jobapp-ref="${ref}"]');
  const isText = one => !['checkbox', 'radio', 'hidden', 'submit', 'button', 'file'].includes(one.type);
  const boxesFrom = first => {
    const all = [...(first.form || document).querySelectorAll('input')];
    const rest = all.slice(all.indexOf(first)).filter(isText);
    if (first.maxLength === 1) return rest.filter(one => one.maxLength === 1);
    const size = first.getBoundingClientRect();
    const isAlike = one => { const box = one.getBoundingClientRect(); return Math.abs(box.top - size.top) < 6 && Math.abs(box.width - size.width) < 6; };
    const end = rest.findIndex(one => !isAlike(one));
    const row = end < 0 ? rest : rest.slice(0, end);
    return size.width <= 120 && row.length >= 4 ? row : [first];
  };`

/**
 * Readies a code field for the app's own typing: field `ref`, or the box
 * `index` places after it when the code goes in one-character boxes. Says how
 * many boxes there are.
 */
export const codeFieldScript = (ref: number, index: number): string => `(() => {
  ${CODE_BOXES(ref)}
  if (!first || first.tagName !== 'INPUT') return { error: 'Element ${ref} is not a field for a code. Read the page again.' };
  const boxes = boxesFrom(first);
  const el = boxes[${index}];
  if (!el) return { error: 'The code is longer than the page has boxes for.' };
  el.scrollIntoView({ behavior: 'instant', block: 'center' });
  el.focus();
  el.select();
  return { boxes: boxes.length };
})()`

/** How many characters of a code the page kept, in all the boxes from field `ref` on. */
export const codeHeldScript = (ref: number): string => `(() => {
  ${CODE_BOXES(ref)}
  return first ? boxesFrom(first).map(one => one.value.trim()).join('').length : 0;
})()`

/**
 * The button `ref` of a sign-in, sign-up or code form, as a point to press.
 * Refused on anything that could be the application itself: a form that takes
 * a file or free text, has many fields, or asks for no password, email or code.
 */
export const accountFormScript = (ref: number): string => String.raw`(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  const words = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  const isShown = one => { const b = one.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(one).visibility !== 'hidden'; };
  const around = el.form || el.closest('form, [role="dialog"], [aria-modal="true"]') || document.querySelector('main, [role="main"]') || document.body;
  const fields = [...around.querySelectorAll('input, select, textarea')].filter(one => one.type === 'file' || (isShown(one) && !['hidden', 'submit', 'button', 'checkbox', 'radio'].includes(one.type)));
  const about = one => [one.type, one.name, one.id, one.autocomplete, one.placeholder, one.getAttribute('aria-label')].join(' ');
  const isAccount = fields.some(one => one.type === 'password' || one.hasAttribute('data-jobapp-secret') || one.type === 'email' || /e-?mail|user.?name|one-time-code|otp|verif|\bcode\b/i.test(about(one)) || one.maxLength === 1);
  const hasPassword = fields.some(one => one.type === 'password' || one.hasAttribute('data-jobapp-secret'));
  const does = hasPassword ? /\b(sign ?in|log ?in|sign ?up|register|create|continue|next|verify|verification|confirm|activate|submit|send|resend|reset|change|save|set|update)\b/i : /\b(sign ?in|log ?in|sign ?up|register|create|continue|next|verify|verification|confirm|activate|submit|send|resend|reset)\b/i;
  if (!does.test(words)) return { error: 'Element ${ref} ("' + words.slice(0, 40) + '") does not sign in or up.' };
  if (fields.some(one => one.type === 'file' || one.tagName === 'TEXTAREA') || fields.length > 12 || !isAccount) return { error: 'That button is not on a form for an account. An application is sent with submit_form.' };
  const headings = [...(around.closest('main, [role="main"], [role="dialog"]') || document).querySelectorAll('h1, h2, h3, h4, legend, [role="heading"]')].filter(isShown).map(one => one.innerText).join(' ');
  if (!hasPassword && /\b(forgot|reset|recover)/i.test(words + ' ' + headings)) return { error: 'That asks the site to email a new password: use reset_password for it.' };
  el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
})()`

/**
 * The button `ref` that asks a site to email a new password, as a point to
 * press. Only on a form that asks for an email and nothing else, with the
 * user's own typed in.
 */
export const resetFormScript = (ref: number, email: string): string => String.raw`(() => {
  const el = document.querySelector('[data-jobapp-ref="${ref}"]');
  if (!el) return { error: 'No element ${ref} on this page now. Read the page again.' };
  const words = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  if (!/\b(reset|recover|send|submit|continue|next|request|email|forgot)\b/i.test(words)) return { error: 'Element ${ref} ("' + words.slice(0, 40) + '") does not ask for a new password.' };
  const isShown = one => { const b = one.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(one).visibility !== 'hidden'; };
  const around = el.form || el.closest('form, [role="dialog"], [aria-modal="true"]') || document.querySelector('main, [role="main"]') || document.body;
  const fields = [...around.querySelectorAll('input, select, textarea')].filter(one => one.type === 'file' || (isShown(one) && !['hidden', 'submit', 'button', 'checkbox', 'radio'].includes(one.type)));
  const place = (around.closest('main, [role="main"], [role="dialog"]') || document.body).innerText + ' ' + location.href + ' ' + document.title;
  if (fields.some(one => one.type === 'password' || one.type === 'file' || one.tagName === 'TEXTAREA') || fields.length > 3 || !/forgot|reset|recover/i.test(words + ' ' + place)) return { error: 'This is not the site\'s "forgot password" page. Click its "Forgot password" link first, then read the page again.' };
  if (!fields.some(one => (one.value || '').trim().toLowerCase() === ${JSON.stringify(email.toLowerCase())})) return { error: 'Type ' + ${JSON.stringify(email)} + ' in the email field first.' };
  el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
})()`

/** What a page shows once a password was sent: whether it still asks for one, what it says is wrong, and whether it waits for an email. */
export type LoginPage = { isReady: boolean; asks: boolean; error: string; isTaken: boolean; waitsForMail: boolean; hasCaptcha: boolean; offersSignIn: boolean }

export const loginPageScript = String.raw`(() => {
  const isShown = one => { const b = one.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(one).visibility !== 'hidden'; };
  const text = (document.body?.innerText || '').replace(/[ \t]+/g, ' ');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const wrong = /\b(wrong|incorrect|invalid|not recogni[sz]ed|(does|do|did)(n'?t| not) match|not found)\b/i;
  const of = /\b(password|credentials|e-?mail( address)?|user ?name|log ?in|sign ?in|details)\b/i;
  const taken = /\b(account|e-?mail( address)?|user ?name)\b.{0,60}\balready\b.{0,20}\b(exists?|registered|in use|taken|used)\b|\balready (exists|registered|in use|taken)\b(?!\s*\?)/i;
  const locked = /\baccount\b.{0,40}\block(ed)?\b|\b(couldn'?t|could not|unable to) (sign|log) (you )?in\b/i;
  const error = lines.find(line => line.length < 300 && ((wrong.test(line) && of.test(line)) || taken.test(line) || locked.test(line))) || '';
  return {
    isReady: document.readyState === 'complete' && text.trim().length > 20,
    asks: [...document.querySelectorAll('input[type="password"], input[data-jobapp-secret]')].some(isShown),
    error: error.slice(0, 200),
    isTaken: taken.test(error),
    waitsForMail: /\b(verify|confirm|activate)\b.{0,50}\b(e-?mail|account)\b|\b(sent|emailed)\b.{0,60}\b(e-?mail|link|code|you)\b|\bcheck your (e-?mail|inbox)\b/i.test(text.slice(0, 5000)),
    hasCaptcha: [...document.querySelectorAll('iframe[src*="captcha"], iframe[src*="challenges.cloudflare"], iframe[src*="arkoselabs"]')].some(one => { const b = one.getBoundingClientRect(); return b.width > 100 && b.height > 70 && getComputedStyle(one).visibility !== 'hidden'; }),
    offersSignIn: [...document.querySelectorAll('a, button, [role="button"]')].some(one => isShown(one) && /^(sign|log) ?in$/i.test((one.innerText || '').trim())),
  };
})()`

/** Where Google's sign-in stands, and what to press next: the user's account, or the button that agrees. */
export const googleStepScript = (email: string): string => String.raw`(() => {
  const host = location.hostname;
  const text = (document.body ? document.body.innerText : '').trim();
  const isShown = one => { const b = one.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(one).visibility !== 'hidden'; };
  const at = (kind, one) => { one.scrollIntoView({ behavior: 'instant', block: 'center' }); const b = one.getBoundingClientRect(); return { host, kind, text: text.slice(0, 4000), x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
  if (document.readyState !== 'complete' || !text) return { host, kind: 'loading', text: '' };
  if ([...document.querySelectorAll('input[type="password"]')].some(isShown)) return { host, kind: 'password', text };
  const wanted = ${JSON.stringify(email.toLowerCase())};
  const account = [...document.querySelectorAll('[data-identifier], [data-email]')].filter(isShown).find(one => (one.getAttribute('data-identifier') || one.getAttribute('data-email') || '').toLowerCase() === wanted);
  if (account) return at('account', account);
  const agree = [...document.querySelectorAll('button, [role="button"]')].filter(isShown).find(one => /^(continue|allow|confirm|next)$/i.test((one.innerText || '').trim()));
  // Only a page that shows the user's own address: never another account signed in to the same browser.
  if (agree && text.toLowerCase().includes(wanted)) return at('consent', agree);
  return { host, kind: 'other', text: text.slice(0, 300) };
})()`
