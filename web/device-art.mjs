const ink = '#181c20';
const blue = '#236190';
const red = '#db482e';

function text(ctx, value, x, y, size, color = ink, weight = 700, align = 'left') {
  ctx.font = `${weight} ${size}px Arial, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(value, x, y);
}

function tile(ctx, x, y, w, h, color, radius = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
}

function arrow(ctx, x, y, angle, radius, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.lineTo(radius, radius * .64);
  ctx.lineTo(-radius, radius * .64);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

const legends = [
  [['`','~'],['1','!'],['2','@'],['3','#'],['4','$'],['5','%'],['6','^'],['7','&'],['8','*'],['9','('],['0',')'],['-','_'],['=','+'],['del']],
  [['tab'],['Q'],['W'],['E'],['R'],['T'],['Y'],['U'],['I'],['O'],['P'],['[','{'],[']','}'],['\\','|']],
  [['fn'],['Aa'],['A'],['S'],['D'],['F'],['G'],['H'],['J'],['K'],['L'],[';',':'],["'",'"'],['ok']],
  [['ctrl'],['opt'],['alt'],['Z'],['X'],['C'],['V'],['B'],['N'],['M'],[',','<'],['.','>'],['/','?'],['space']],
];
const colorKeys = { tab: '#d5d5d2', fn: red, Aa: '#2b6593', ctrl: '#d0d0cd', opt: '#2ec593', alt: '#d0d0cd' };
const directions = { ';': 0, ',': -Math.PI / 2, '.': Math.PI, '/': Math.PI / 2 };

export function keyboardStrip(ctx, row) {
  // Coordinates here are a 1400 × 64 master, with a 100-unit pitch.
  ctx.save();
  ctx.scale(2, 2);
  tile(ctx, 0, 0, 1400, 64, '#92938e', 7);
  tile(ctx, 2, 2, 1396, 60, '#e9e9e5', 6);
  tile(ctx, 4, 4, 1392, 55, '#f5f4ef', 5);
  legends[row].forEach(([primary, alternate], col) => {
    const x = col * 100 + 50;
    const special = colorKeys[primary];
    if (special) tile(ctx, x - 41, 4, 82, 55, special, 1);
    if (primary === 'del' || primary === 'ok') {
      tile(ctx, x - 41, 4, 82, 55, '#141719', 2);
      if (primary === 'del') tile(ctx, x - 41, 4, 82, 28, red, 1);
      text(ctx, primary, x + (primary === 'ok' ? -20 : 6), 16, 23, '#fff', 700, 'center');
      text(ctx, primary === 'ok' ? '↵' : '⬅', x + 4, 43, 42, '#fff', 700, 'center');
    } else if (primary === 'space') {
      ctx.fillStyle = ink;
      ctx.fillRect(x - 25, 40, 50, 8);
      ctx.fillRect(x - 25, 32, 8, 10);
      ctx.fillRect(x + 17, 32, 8, 10);
    } else if (row === 0 && col === 0) {
      tile(ctx, x - 41, 4, 82, 25, red, 1);
      text(ctx, 'esc', x, 17, 22, '#fff', 700, 'center');
      text(ctx, primary, x - 10, 46, 28, ink, 700, 'center');
      text(ctx, alternate, x + 13, 43, 23, blue, 700, 'center');
    } else {
      if (Object.hasOwn(directions, primary)) arrow(ctx, x - 9, 40, directions[primary], 21, '#e64f2c');
      const symbolShift = alternate ? -8 : 0;
      const foreground = primary === 'fn' || primary === 'Aa' ? '#fff' : ink;
      text(ctx, primary, x + symbolShift, 32, special ? 32 : 45, foreground, 700, 'center');
      if (alternate) text(ctx, alternate, x + 20, 17, 30, blue, 700, 'center');
    }
  });
  ctx.restore();
}
