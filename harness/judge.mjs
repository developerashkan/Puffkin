// Fixed limits live in limits.json and are not loosened to make a run pass.
export function judge(name, values, limits) {
  let ok = true;
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    const v = values[k], pass = typeof v === 'number' && v >= (lo ?? -Infinity) && v <= (hi ?? Infinity);
    if (!pass) ok = false;
    console.log(pass ? 'PASS' : 'FAIL', `${name}.${k}`, v, `[${lo ?? '-'} .. ${hi ?? '-'}]`);
  }
  return ok;
}
