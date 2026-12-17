import { errorText, setText, t } from './i18n.mjs';

const get = id => document.getElementById(id);
const panel = get('tf-editor');
const fields = get('tf-actions');
const entries = get('tf-entries');
const status = get('tf-status');
const upload = get('tf-upload');
const up = get('tf-up');
const folder = get('tf-folder');
const image = get('sd');
const empty = get('noSd');
const decoder = new TextDecoder();
const operation = { list: 0, read: 1, upload: 2, mkdir: 3, rename: 4, remove: 5 };
let directory = '';
let revision = 0;
let pending;
let busy = false;
let locked = false;
let engine;

export function tfSelection() {
  const file = image.files[0];
  const key = empty.checked ? 'empty' : (file ? 'image-' + revision : 'default');
  return { key, file, area: get('area').checked };
}

export function tfEditing() {
  return busy;
}

export function lockTfEditor(value) {
  locked = value;
  updateControls();
  if (locked || empty.checked) {
    entries.replaceChildren();
    setText(status, locked ? 'locked' : 'noCard');
  } else if (panel.open && !busy) {
    perform(refresh);
  }
}

function updateControls() {
  get('choose-image').disabled = image.disabled = empty.disabled = busy || locked;
  fields.disabled = busy || locked || empty.checked;
  up.disabled = !directory;
}

function request(op, path = '', data) {
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    engine.postMessage({ type: 'tf-edit', selection: tfSelection(), operation: op, path, data });
  });
}

export function receiveTfEdit({ data, error }) {
  if (!pending) return;
  const { resolve, reject } = pending;
  pending = undefined;
  if (error) reject(new Error(error));
  else resolve(data);
}

function pathTo(name) {
  return directory ? directory + '/' + name : name;
}

async function refresh() {
  const { entries: list, format } = JSON.parse(decoder.decode(await request(operation.list, directory)));
  list.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  get('tf-path').textContent = '/' + directory;
  entries.replaceChildren(...list.map(row));
  setText(status, () => format + ' · ' + (list.length ? t('items', list.length) : t('emptyDir')));
}

async function perform(action) {
  if (busy || locked || empty.checked) return;
  busy = true;
  updateControls();
  try {
    await action();
  } catch (error) {
    setText(status, () => errorText(error.message));
  } finally {
    busy = false;
    updateControls();
  }
}

async function openDirectory(path) {
  const previous = directory;
  directory = path;
  try {
    await refresh();
  } catch (error) {
    directory = previous;
    throw error;
  }
}

export function downloadTfFile(data, name) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function button(text, action) {
  const control = document.createElement('button');
  control.type = 'button';
  setText(control, text);
  control.onclick = () => perform(action);
  return control;
}

function row({ name, directory: isDirectory, size }) {
  const item = document.createElement('li');
  const description = document.createElement('div');
  const path = pathTo(name);
  if (isDirectory) {
    description.append(button(() => name + '/', () => openDirectory(path)));
  } else {
    const title = document.createElement('strong');
    title.textContent = name;
    const meta = document.createElement('small');
    setText(meta, () => t('size', size));
    description.append(title, meta);
  }
  const actions = document.createElement('div');
  if (!isDirectory) {
    actions.append(button('download', async () => downloadTfFile(await request(operation.read, path), name)));
  }
  actions.append(
    button('rename', async () => {
      const next = prompt(t('newName'), name);
      if (next === null || next === name) return;
      await request(operation.rename, path, next);
      await refresh();
    }),
    button('delete', async () => {
      if (!confirm(t('confirmDelete', name))) return;
      await request(operation.remove, path);
      await refresh();
    }),
  );
  item.append(description, actions);
  return item;
}

export function setupTfEditor(worker) {
  engine = worker;
  panel.addEventListener('toggle', () => {
    if (panel.open) lockTfEditor(locked);
  });
  const selectionChanged = () => {
    directory = '';
    get('tf-path').textContent = '/';
    entries.replaceChildren();
    lockTfEditor(locked);
  };
  get('choose-image').onclick = () => image.click();
  get('choose-upload').onclick = () => upload.click();
  image.addEventListener('change', () => {
    const file = image.files[0];
    setText(get('image-name'), file ? () => file.name : 'defaultImage');
    revision++;
    selectionChanged();
  });
  empty.addEventListener('change', selectionChanged);
  up.onclick = () => perform(() => openDirectory(directory.split('/').slice(0, -1).join('/')));
  get('tf-export').onclick = () => perform(async () => {
    downloadTfFile(await request('image'), 'cardputer-tf.img');
  });
  upload.onchange = () => perform(async () => {
    const files = Array.from(upload.files);
    upload.value = '';
    const failed = [];
    for (const file of files) {
      try {
        if (file.size > 256 * 1024 * 1024) throw new Error('largeFile');
        await request(operation.upload, pathTo(file.name), file);
      } catch (error) {
        failed.push({ name: file.name, message: error.message });
      }
    }
    await refresh();
    if (failed.length) setText(status, () => failed.map(({ name, message }) =>
      name + ' · ' + errorText(message)).join(' · '));
  });
  get('tf-mkdir').onsubmit = event => {
    event.preventDefault();
    perform(async () => {
      const name = folder.value;
      if (name.includes('/')) throw new Error('singleFolder');
      await request(operation.mkdir, pathTo(name));
      folder.value = '';
      await refresh();
    });
  };
}
