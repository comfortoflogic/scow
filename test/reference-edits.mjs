// Compare the values of owned records with the ordinary mutable model while
// preserving undefined fields and array order. These fixtures contain trees.
export function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v).map((k) => [k, plain(v[k])]));
  return v;
}
// The same edit runs on plain JS and on the draft. The last two integers select
// existing positions or supply values. Keep opcode numbers stable for replay.
export function run(d, op) {
  const a = d.items;
  const i = a.length ? op[1] % a.length : 0;
  const j = a.length ? op[2] % a.length : 0;
  const value = { n: op[2], nested: { flag: !!(op[2] & 1) } };
  switch (op[0]) {
    case 0:
      if (a.length < 24) a.push(value);
      break;
    case 1:
      a.pop();
      break;
    case 2:
      if (a.length < 24) a.unshift(value);
      break;
    case 3:
      a.shift();
      break;
    case 4:
      if (a.length) a[i].n += op[2];
      break;
    case 5:
      if (a.length) a[i].nested.flag = !a[i].nested.flag;
      break;
    case 6:
      if (a.length) a.splice(i, 1, value);
      break;
    case 7:
      if (a.length && i !== j) {
        const item = a[i];
        a[i] = a[j];
        a[j] = item;
      }
      break;
    case 8:
      a.sort((x, y) => x.n - y.n);
      break;
    case 9:
      a.reverse();
      break;
    case 10:
      if (a.length < 24) a.splice(i, 0, value);
      break;
    case 11:
      if (a.length) a.splice(i, 1);
      break;
    case 12:
      d.props[`key${op[1] % 7}`] = op[2];
      break;
    case 13:
      delete d.props[`key${op[1] % 7}`];
      break;
    case 14:
      d.props[`key${op[1] % 7}`] = undefined;
      break;
    case 15:
      if (a.length) {
        const old = a[i];
        a[i] = value;
        old.n = -999;
      }
      break;
    case 16:
      if (a.length) {
        const old = a.splice(i, 1)[0];
        a.splice(j, 0, old);
        old.n++;
      }
      break;
    case 17:
      if (a.length) a.length = i;
      break;
    case 18:
      if (a.length) a[i] = value;
      break;
    case 19:
      if (a.length) {
        const x = a[i].nested;
        a[i].nested = { flag: false };
        x.flag = true;
      }
      break;
  }
}
