import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

export function serialMonitor(output) {
  const terminal = new Terminal({
    disableStdin: true,
    convertEol: true,
    scrollback: 2000,
    fontFamily: 'Consolas, "Microsoft YaHei", monospace',
    fontSize: 13,
    lineHeight: 1.4,
    cursorInactiveStyle: 'none',
    theme: { background: '#101111', foreground: '#dedede', green: '#68db89' },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);

  // The closed details panel has no dimensions. Keep parsing output until it opens.
  new ResizeObserver(() => {
    if (!output.clientWidth || !output.clientHeight) return;
    if (!terminal.element) terminal.open(output);
    fit.fit();
  }).observe(output);

  return {
    write: text => terminal.write(text),
    // Queue resets with incoming bytes so pending writes cannot undo a clear.
    clear: () => terminal.write('\x18\x1bc'),
    // Cancel incomplete sequences and reset attributes without losing boot history.
    reset: () => terminal.write('\x18\x1b[0m'),
  };
}
