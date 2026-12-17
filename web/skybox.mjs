import { setText, t } from './i18n.mjs';
import { storage } from './storage.mjs';

const defaultPhoto = new URL('./assets/artist-workshop.webp', import.meta.url);
const skyStore = (mode, action) => storage('cardputer-sim-environment', 'skybox', mode, action);

async function decode(file) {
  const photo = new Image();
  const url = file ? URL.createObjectURL(file) : defaultPhoto.href;
  try {
    photo.src = url;
    await photo.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(4096, photo.naturalWidth);
    canvas.height = Math.round(canvas.width / 2);
    if (canvas.width < 2) throw new Error('Image too small');
    canvas.getContext('2d', { alpha: false }).drawImage(photo, 0, 0, canvas.width, canvas.height);
    return { canvas, stretched: photo.naturalWidth !== 2 * photo.naturalHeight };
  } finally {
    if (file) URL.revokeObjectURL(url);
  }
}

export async function setupSkybox(setPanorama) {
  const picker = document.getElementById('sky-file');
  const choose = document.getElementById('sky-choose');
  const reset = document.getElementById('sky-default');
  const preview = document.getElementById('sky-preview');
  const name = document.getElementById('sky-name');
  const status = document.getElementById('sky-status');
  let custom = false;
  function updateName() {
    if (!custom) name.textContent = name.title = t('skyDefault');
  }
  document.addEventListener('localechange', updateName);

  async function apply(file, save) {
    choose.disabled = reset.disabled = true;
    setText(status, 'skyLoading');
    try {
      if (file && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
        setText(status, 'skyFormat');
        return;
      }
      const { canvas, stretched } = await decode(file);
      setPanorama(canvas);
      preview.getContext('2d').drawImage(canvas, 0, 0, preview.width, preview.height);
      custom = !!file;
      if (custom) name.textContent = name.title = file.name;
      else updateName();
      setText(status, stretched ? 'skyRatio' : '');
      if (save) {
        await skyStore('readwrite', store => file ? store.put(file, 'active') : store.delete('active'))
          .catch(() => { setText(status, 'skySave'); });
      }
    } catch {
      setText(status, 'skyFailed');
    } finally {
      choose.disabled = false;
      reset.disabled = !custom;
    }
  }

  choose.onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (file) apply(file, true);
  };
  reset.onclick = () => apply(null, true);
  const saved = await skyStore('readonly', store => store.get('active')).catch(() => null);
  await apply(saved, false);
  if (saved && !custom) await apply(null, true);
}
