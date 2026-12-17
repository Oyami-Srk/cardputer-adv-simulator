import { t } from './i18n.mjs';
const panel = document.getElementById('network');
const status = document.getElementById('network-status');
const body = document.getElementById('network-frames');
const clear = document.getElementById('network-clear');
const download = document.getElementById('network-export');

const FRAME_LIMIT = 4096;
const BYTE_LIMIT = 8 * 1024 * 1024;
const DISPLAY_LIMIT = 100;
const frames = [];
let retainedBytes = 0;
let discarded = 0;
let updatePending = false;

export function clearNetworkFrames() {
  frames.length = 0;
  retainedBytes = discarded = 0;
  render();
}

export function addNetworkFrames(buffer) {
  const input = new DataView(buffer);
  discarded += input.getUint32(0, true);
  for (let offset = 4; offset < input.byteLength;) {
    const length = input.getUint32(offset, true);
    offset += 4;
    // Upstream netcap message: [5][direction][timestamp in µs, u64 LE][Ethernet].
    const timestamp = Number(input.getBigUint64(offset + 2, true));
    const data = new Uint8Array(buffer.slice(offset + 10, offset + length));
    frames.push({ direction: input.getUint8(offset + 1), timestamp, data });
    retainedBytes += data.byteLength;
    offset += length;
  }
  let expired = 0;
  while (frames.length - expired > FRAME_LIMIT || retainedBytes > BYTE_LIMIT) {
    retainedBytes -= frames[expired++].data.byteLength;
  }
  frames.splice(0, expired);
  discarded += expired;
  if (panel.open && !updatePending) {
    updatePending = true;
    setTimeout(() => {
      updatePending = false;
      render();
    }, 100);
  }
}

function mac(data) {
  return Array.from(data, octet => octet.toString(16).padStart(2, '0')).join(':');
}

function endpoints(data) {
  if (data.byteLength < 14) return ['Ethernet', '—', '—'];
  const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = header.getUint16(12);
  const ethernet = [mac(data.subarray(6, 12)), mac(data.subarray(0, 6))];
  if (type !== 0x0800 || data.byteLength < 34) {
    const protocols = { 0x0806: 'ARP', 0x86dd: 'IPv6', 0x888e: 'EAPOL' };
    return [protocols[type] ?? 'Ethernet', ...ethernet];
  }

  const source = data.subarray(26, 30).join('.');
  const destination = data.subarray(30, 34).join('.');
  const protocol = data[23];
  const transport = 14 + (data[14] & 0x0f) * 4;
  const firstFragment = (header.getUint16(20) & 0x1fff) === 0;
  if ((protocol === 6 || protocol === 17) && transport >= 34 && firstFragment && transport + 4 <= data.byteLength) {
    const from = header.getUint16(transport);
    const to = header.getUint16(transport + 2);
    const udpName = [67, 68].includes(from) && [67, 68].includes(to) ? 'DHCP' : 'UDP';
    return [protocol === 6 ? 'TCP' : udpName, source + ':' + from, destination + ':' + to];
  }
  return [{ 1: 'ICMP', 6: 'TCP', 17: 'UDP' }[protocol] ?? 'IPv4', source, destination];
}

function render() {
  clear.disabled = !frames.length && !discarded;
  download.disabled = !frames.length;
  status.textContent = frames.length ? t('retained', frames.length) : t('noFrames');
  if (frames.length > DISPLAY_LIMIT) status.textContent += ' · ' + t('latest', DISPLAY_LIMIT);
  if (discarded) status.textContent += ' · ' + t('dropped', discarded);
  if (!panel.open) return;

  const rows = document.createDocumentFragment();
  for (const { direction, timestamp, data } of frames.slice(-DISPLAY_LIMIT).reverse()) {
    const row = document.createElement('tr');
    const time = (timestamp / 1_000_000).toFixed(6);
    for (const value of [time, t(direction === 0 ? 'outgoing' : 'incoming'), ...endpoints(data), data.byteLength]) {
      row.insertCell().textContent = value;
    }
    rows.append(row);
  }
  body.replaceChildren(rows);
}

document.addEventListener('localechange', render);
panel.addEventListener('toggle', render);
render();
clear.onclick = clearNetworkFrames;
download.onclick = () => {
  const snapLength = 65535;
  const header = new DataView(new ArrayBuffer(24));
  header.setUint32(0, 0xa1b2c3d4, true);
  header.setUint16(4, 2, true);
  header.setUint16(6, 4, true);
  header.setUint32(16, snapLength, true);
  header.setUint32(20, 1, true); // LINKTYPE_ETHERNET
  const chunks = [header.buffer];
  for (const { timestamp, data } of frames) {
    const captured = data.subarray(0, snapLength);
    const record = new DataView(new ArrayBuffer(16));
    record.setUint32(0, Math.floor(timestamp / 1_000_000), true);
    record.setUint32(4, timestamp % 1_000_000, true);
    record.setUint32(8, captured.byteLength, true);
    record.setUint32(12, data.byteLength, true);
    chunks.push(record.buffer, captured);
  }
  const url = URL.createObjectURL(new Blob(chunks, { type: 'application/vnd.tcpdump.pcap' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'virtual-wifi.pcap';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
