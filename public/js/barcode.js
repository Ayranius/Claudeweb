// Code-128 (Zeichensatz B) als SVG – lesbar mit jedem handelsüblichen Barcodescanner.
export const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const STOP = 106;

/** Liefert die Symbolwerte inkl. Start, Prüfziffer und Stopp. */
export function code128Values(text) {
  const values = [START_B];
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Zeichen „${ch}“ kann nicht als Code 128B kodiert werden`);
    values.push(c - 32);
  }
  let sum = START_B;
  for (let i = 1; i < values.length; i++) sum += values[i] * i;
  values.push(sum % 103, STOP);
  return values;
}

/** Breiten der Striche/Lücken (abwechselnd, beginnend mit Strich). */
export function code128Widths(text) {
  return code128Values(text).flatMap((v) => CODE128_PATTERNS[v].split('').map(Number));
}

export function code128Svg(text, { height = 50, module = 2, quiet = 10 } = {}) {
  const widths = code128Widths(text);
  const total = widths.reduce((a, b) => a + b, 0);
  const width = (total + quiet * 2) * module;
  const ns = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(ns, 'svg');
  el.setAttribute('viewBox', `0 0 ${width} ${height}`);
  el.setAttribute('class', 'barcode');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `Barcode ${text}`);
  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', width); bg.setAttribute('height', height); bg.setAttribute('fill', '#fff');
  el.append(bg);
  let x = quiet * module;
  let d = '';
  widths.forEach((w, i) => {
    if (i % 2 === 0) d += `M${x} 0h${w * module}v${height}h-${w * module}z`;
    x += w * module;
  });
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  el.append(path);
  return el;
}
