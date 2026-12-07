// BLE-441: same frozen inputs and full-output assertions, with an independently
// reviewed hash delta for each affected case. The old installs still require the
// original hashes. This is not an either/or comparison and never inspects output.
const changes = new Map<string, readonly [string, string]>([
  // Huxleys: type clear cancellation/postponement/relocation; warn for literal-only text.
  [
    '0f86aab9fe1e7b99ebeb43ea13068c43ecb37856d98209974eab491c45ef0e12',
    [
      'huxleys-neue-welt-programme-v2',
      'f20b6250128d92976669eac6a69691cd0eeaa3fdbc3c79b45eff68de24a35c5c',
    ],
  ],
  [
    '043d01e7e832cd633b4c852d4ab5a89d8841c6449f419c6d8c8979ad29a161ce',
    [
      'huxleys-neue-welt-programme-v2',
      '7d28a138b029ee87bf58445ecdd5475e96150e50f6d96b973bfe55aaca17383c',
    ],
  ],
  // Metropol: type relocation/postponement; keep the offsite event unassigned.
  [
    '4150edeaabe18b08057e893d5a50a90b27727fa5d39e18ce1974677f17f15945',
    ['metropol-programme-v2', '091209a69f54c3371a612a09d6ef244ddfb925b992dfe01457162b82641b07a0'],
  ],
  [
    'a3efff9db671c4b304fec450c8ce1a07083b117f605a87e8acc06d2a8891ecc5',
    ['metropol-programme-v2', '199932f129e63f49f7b851e279c61570a1ff76c8d24b2a82492c04a8a29fd43c'],
  ],
  [
    '53f37adf504aca16a92203dfb153c10cee58c9d998d76c3080d426e228c1e0e5',
    ['metropol-programme-v2', '43ec2e5cef0034b3025ed178d277675dad8869ab242fbcb0d8efbca8288887ef'],
  ],
  // Mikropol: literal sold-out badge remains a notice; no lifecycle inferred.
  [
    '0cabef7ae394db73e716ac4593eec28a9cad6e64398ce509d78d56760456677e',
    ['mikropol-programme-v2', '42882052e7b5297ec17e7e06f492f5ede2dc29ead8296a07533b3d65879ae108'],
  ],
  [
    '7bd8b73da5a3b642f2727ba8597ab9e9b256df25724f3d83ff2eb56b546d230b',
    ['mikropol-programme-v2', 'dbb272337c5f358751ba384cef1ca4b2673dc9018e857e1c1d007536b731cd2d'],
  ],
  // Monarch: same programme fallback URLs, now with row evidence and warnings.
  [
    '82adb4f4325c61675c50834aa47016bd2d3022e07870f70f0d311f2260a83220',
    ['monarch-programme-v3', '6728518c692902fa5cfa8ce80a9711079fc0799ae8150493a8e8dcbd4b7a582d'],
  ],
  [
    'f4a6e7e2fac4054093692d32ecf492b27f04cca1f8e7e36d2971b85180b84179',
    ['monarch-programme-v3', '9c2f3947ca80350b22d309067552b0f8cfd09de83afa5cc4036cf6d5b88ccc31'],
  ],
  [
    '2991078d00ca38303d4aa17a7babf8262b259e8d612ebd32c50bafa32dbf08ac',
    ['monarch-programme-v3', '32bcddb030881da993526124cb225e9689d59e96322c7cb836dfc26a61bc7d9e'],
  ],
  // Prachtwerk: keep the literal undated postponement, with typed lifecycle.
  [
    '2b463881a8122f62a216ce27882a0dc2053eb48c208bfc300b5d237f4f56c1b9',
    ['prachtwerk-programme-v2', '810ae68b21a2babe6b7937c3f8e4201c79e6d01e36e901c4d7be6a6a5d97998d'],
  ],
  // Maschinenhaus: joint-room text stays literal; the dated postponement becomes typed.
  [
    '3881f553620d0224eea6011efa8dfacbc5919804d61b44c7bbd4bb46d63eb4d8',
    [
      'maschinenhaus-programme-v1',
      '18a3783d544155bd5fa26b0a286f6e459ede1fbcc39da30b5e0f1b5098eff4c0',
    ],
  ],
  [
    '42e437dd3e3441d13365712415198956f70da25f0448f917e1ebb273ec978592',
    [
      'maschinenhaus-programme-v1',
      '3e28121b1e333c21158c0e677690cd2b0abc98bed8cf014aaddc6e4fda212778',
    ],
  ],
]);

export function expectedFieldTierHash(version: string, original: string) {
  const change = changes.get(original);
  if (!change) return original;
  const [predecessor, updated] = change;
  return predecessor === version || version === 'monarch-programme-v2' ? original : updated;
}
