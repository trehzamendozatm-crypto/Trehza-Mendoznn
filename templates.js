// Catalogue BIOZONE : 40 modèles (5 gratuits + 35 premium)
// id | nom | fond1 | fond2 | texte | accent | sombre(1/0) | style

const FREE_ROWS = [
  'classic|Classique|FFFFFF|E8EEFF|0F172A|2563EB|0|soft',
  'rose|Rose doux|FFF1F7|FFD1E5|4A1230|EC4899|0|round',
  'menthe|Menthe|F0FDF9|C8F5E6|064E3B|10B981|0|soft',
  'nuit|Nuit étoilée|0B1020|1E1B4B|F1F5F9|818CF8|1|glass',
  'sable|Sable chaud|FFFBF2|FFE8C2|4A2E0B|F59E0B|0|sharp',
];

const PREMIUM_ROWS = [
  'aurore|Aurore|FDF2FF|E9D5FF|3B0764|A855F7|0|round',
  'ocean|Océan|ECFEFF|A5F3FC|083344|0891B2|0|soft',
  'coucher|Coucher de soleil|FFF7ED|FDBA74|431407|EA580C|0|round',
  'lavande|Lavande|F5F3FF|DDD6FE|2E1065|7C3AED|0|soft',
  'cerise|Cerise|FFF1F2|FDA4AF|4C0519|E11D48|0|round',
  'foret|Forêt|F0FDF4|86EFAC|052E16|16A34A|0|sharp',
  'minuit|Minuit|020617|172554|E2E8F0|3B82F6|1|glass',
  'neon|Néon|09090B|2E1065|FAFAFA|D946EF|1|outline',
  'cyber|Cyber|020617|042F2E|ECFEFF|22D3EE|1|outline',
  'orNoir|Or noir|0A0A0A|292524|FEF3C7|F59E0B|1|sharp',
  'corail|Corail|FFF5F5|FECACA|450A0A|F87171|0|round',
  'ciel|Ciel|F0F9FF|BAE6FD|0C4A6E|0EA5E9|0|soft',
  'citron|Citron|FEFCE8|FEF08A|422006|CA8A04|0|round',
  'pivoine|Pivoine|FDF4FF|F5D0FE|4A044E|C026D3|0|soft',
  'ardoise|Ardoise|F8FAFC|CBD5E1|0F172A|475569|0|sharp',
  'jade|Jade|ECFDF5|6EE7B7|022C22|059669|0|soft',
  'prune|Prune|2E1065|581C87|FAF5FF|E879F9|1|glass',
  'volcan|Volcan|1C0A00|7C2D12|FFEDD5|FB923C|1|glass',
  'glacier|Glacier|F0FDFA|99F6E4|134E4A|14B8A6|0|glass',
  'bonbon|Bonbon|FFF0F6|BAE6FD|4A1D3B|F472B6|0|round',
  'cafe|Café|FAF5F0|E7D5C0|3B2314|92400E|0|sharp',
  'olive|Olive|F7FEE7|D9F99D|1A2E05|65A30D|0|soft',
  'royal|Royal|1E1B4B|312E81|EEF2FF|FBBF24|1|sharp',
  'flamme|Flamme|FFF1F2|FED7AA|431407|F43F5E|0|outline',
  'brume|Brume|F4F4F5|D4D4D8|18181B|71717A|0|glass',
  'saphir|Saphir|EFF6FF|93C5FD|172554|1D4ED8|0|soft',
  'rubis|Rubis|450A0A|7F1D1D|FEF2F2|FB7185|1|glass',
  'emeraude|Émeraude|022C22|064E3B|ECFDF5|34D399|1|glass',
  'mangue|Mangue|FFFBEB|FCD34D|451A03|F97316|0|round',
  'orchidee|Orchidée|FAF5FF|E9D5FF|3B0764|D946EF|0|outline',
  'galaxie|Galaxie|0F0A1E|3B0764|F5F3FF|A78BFA|1|glass',
  'sakura|Sakura|FFF1F5|FBCFE8|500724|DB2777|0|round',
  'plage|Plage|FFFBEB|A5F3FC|164E63|06B6D4|0|soft',
  'granit|Granit|1C1917|44403C|FAFAF9|A8A29E|1|sharp',
  'diamant|Diamant|F8FAFC|DBEAFE|0B1B3A|2563EB|0|glass',
];

function parse(row, premium, index) {
  const [id, name, c1, c2, text, accent, dark, style] = row.split('|');
  // Prix en pièces : 50 / 80 / 120 selon le niveau
  const price = !premium ? 0 : index < 12 ? 50 : index < 24 ? 80 : 120;
  return { id, name, c1: '#' + c1, c2: '#' + c2, text: '#' + text, accent: '#' + accent, dark: dark === '1', style, premium, price };
}

const LIST = [
  ...FREE_ROWS.map((r, i) => parse(r, false, i)),
  ...PREMIUM_ROWS.map((r, i) => parse(r, true, i)),
];
const TEMPLATES = Object.fromEntries(LIST.map((t) => [t.id, t]));

const RADIUS = { round: '999px', soft: '18px', sharp: '6px', outline: '16px', glass: '22px' };

// CSS d'une page de profil publique pour un modèle donné
function css(t) {
  const card = t.dark ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.92)';
  const bd = t.dark ? 'rgba(255,255,255,.16)' : 'rgba(15,23,42,.08)';
  const rad = RADIUS[t.style] || '18px';
  let lk = `background:${card};border:1px solid ${bd};border-radius:${rad};`;
  if (t.style === 'outline') lk = `background:transparent;border:2px solid ${t.accent};border-radius:${rad};`;
  if (t.style === 'glass') lk += 'backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);';
  return (
    `body{background:linear-gradient(160deg,${t.c1},${t.c2});color:${t.text};min-height:100vh}` +
    `.av{background:${t.accent}}` +
    `.lk{${lk}color:${t.text}}` +
    `.lk:hover{border-color:${t.accent};transform:translateY(-2px)}` +
    `.mut{color:${t.text};opacity:.65}.acc{color:${t.accent}}`
  );
}

module.exports = { TEMPLATES, LIST, css, RADIUS };
