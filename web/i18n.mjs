import zh from './locales/zh-CN.mjs';
import en from './locales/en.mjs';

const locales = { 'zh-CN': zh, en };
const selector = document.getElementById('language');
const preference = 'cardputer-sim.language';
const dynamic = new WeakMap();
let messages = en;

export function t(key, ...values) {
  const text = messages[key] ?? en[key] ?? key;
  if (typeof text === 'function') return text(...values);
  return text.replace(/\{(\d+)\}/g, (_, index) => values[index]);
}

// Keep the source of a dynamic label so changing language never resets device state.
export function setText(element, source) {
  element.dataset.i18n = '';
  dynamic.set(element, source);
  renderText(element);
}

function renderText(element) {
  const source = dynamic.get(element) ?? element.dataset.i18n;
  const text = typeof source === 'function' ? source() : source ? t(source) : '';
  if (element.textContent !== text) element.textContent = text;
}

// The WASM ABI also returns plain UTF-8 diagnostics. Preserve unknown messages verbatim.
const diagnostics = new Map([
  ...['invalidImage', 'invalidFat', 'invalidPath', 'duplicate', 'invalidName', 'invalidWifi', 'invalidFlash']
    .map(key => [zh[key], key]),
  ['TF card slot is empty', 'noCard'],
  ['Invalid TF file operation', 'invalidOperation'],
  ['firmware is resetting without advancing simulation time', 'resetLoop'],
]);

export function errorText(message) {
  const key = diagnostics.get(message) ?? message;
  if (typeof zh[key] === 'string') return t(key);
  const http = /^(wasmFailed|demoFailed) (\d+)$/.exec(message);
  return http ? t(http[1], http[2]) : message;
}

function browserLanguage() {
  return /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
}

function apply(language) {
  for (const button of selector.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', button.value === language);
  }
  messages = locales[language];
  document.documentElement.lang = language;
  document.querySelectorAll('[data-i18n]').forEach(renderText);
  for (const [suffix, attribute] of [['label', 'aria-label'], ['placeholder', 'placeholder'], ['title', 'title']]) {
    const name = 'data-i18n-' + suffix;
    for (const element of document.querySelectorAll('[' + name + ']')) {
      element.setAttribute(attribute, t(element.getAttribute(name)));
    }
  }
  document.dispatchEvent(new Event('localechange'));
}

let override;
try {
  const saved = localStorage.getItem(preference);
  if (Object.hasOwn(locales, saved)) override = saved;
} catch { /* Storage may be disabled. */ }
apply(override ?? browserLanguage());
window.addEventListener('languagechange', () => {
  if (!override) apply(browserLanguage());
});
selector.onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  override = button.value === browserLanguage() ? undefined : button.value;
  apply(button.value);
  try {
    if (override) localStorage.setItem(preference, override);
    else localStorage.removeItem(preference);
  } catch { /* The selection still applies for this page. */ }
};
