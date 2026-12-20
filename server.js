const crypto = require('crypto');
const express = require('express');
const { Telegraf, Markup } = require('telegraf');
const { q, init } = require('./db');
const { TEMPLATES, LIST, css: tplCss, RADIUS } = require('./templates');

const {
  BOT_TOKEN,
  SESSION_SECRET = 'change-me',
  WEBHOOK_SECRET = 'hook',
  CHANNEL_ID,
  GROUP_ID,
  ADMIN_IDS = '',
  PORT = 3000,
} = process.env;

if (!BOT_TOKEN) {
  console.error('BOT_TOKEN manquant');
  process.exit(1);
}

const BOT_USER = process.env.BOT_USERNAME || 'biozonetm_bot';
const PUBLIC = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const admins = ADMIN_IDS.split(',').map((s) => s.trim()).filter(Boolean);
const toUrl = (id, url) => url || (id && String(id).startsWith('@') ? `https://t.me/${String(id).slice(1)}` : 'https://t.me');
const CHANNEL_URL = toUrl(CHANNEL_ID, process.env.CHANNEL_URL);
const GROUP_URL = toUrl(GROUP_ID, process.env.GROUP_URL);

// Packs de recharge en Telegram Stars (1 Star = 1 pièce, bonus sur les gros packs)
const PACKS = {
  p50: { stars: 50, coins: 50 },
  p100: { stars: 100, coins: 110 },
  p250: { stars: 250, coins: 300 },
};

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

/* ------------------------------------------------------------------ */
/*  LOGIQUE COMMUNE (utilisateurs, modèles, achats)                    */
/* ------------------------------------------------------------------ */
const bot = new Telegraf(BOT_TOKEN);

async function memberOf(chat, userId) {
  if (!chat) return true;
  try {
    const m = await bot.telegram.getChatMember(chat, userId);
    if (m.status === 'restricted') return m.is_member === true;
    return ['creator', 'administrator', 'member'].includes(m.status);
  } catch (e) {
    console.error('getChatMember', chat, e.description || e.message);
    return false;
  }
}
const joinedId = async (id) => (await memberOf(CHANNEL_ID, id)) && (await memberOf(GROUP_ID, id));

async function getUser(id) {
  const r = await q('SELECT * FROM users WHERE tg_id=$1', [id]);
  return r.rows[0];
}
async function ensureUser(id, firstName) {
  await q('INSERT INTO users (tg_id, first_name) VALUES ($1,$2) ON CONFLICT (tg_id) DO NOTHING', [id, firstName || '']);
}
async function ownedSet(id) {
  const r = await q('SELECT template FROM purchases WHERE tg_id=$1', [id]);
  return new Set(r.rows.map((x) => x.template));
}
async function owns(id, tplId) {
  const t = TEMPLATES[tplId];
  if (!t) return false;
  if (!t.premium) return true;
  return (await q('SELECT 1 FROM purchases WHERE tg_id=$1 AND template=$2', [id, tplId])).rowCount > 0;
}
async function useTemplate(id, tplId) {
  if (!(await owns(id, tplId))) return false;
  await q('UPDATE users SET template=$1 WHERE tg_id=$2', [tplId, id]);
  return true;
}
async function buyTemplate(id, tplId) {
  const t = TEMPLATES[tplId];
  if (!t) return { ok: false, error: 'Modèle inconnu.' };
  if (!t.premium) return { ok: true, already: true };
  const ins = await q('INSERT INTO purchases (tg_id,template,price) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1', [id, tplId, t.price]);
  if (!ins.rowCount) return { ok: true, already: true };
  const r = await q('UPDATE users SET coins=coins-$1 WHERE tg_id=$2 AND coins>=$1 RETURNING coins', [t.price, id]);
  if (!r.rowCount) {
    await q('DELETE FROM purchases WHERE tg_id=$1 AND template=$2', [id, tplId]);
    return { ok: false, error: `Solde insuffisant : ${t.price} pièces nécessaires.` };
  }
  return { ok: true, coins: r.rows[0].coins };
}

/* ------------------------------------------------------------------ */
/*  BOT                                                                */
/* ------------------------------------------------------------------ */
const arg = (ctx) => (ctx.message?.text || '').split(/\s+/).slice(1);
const argText = (ctx) => (ctx.message?.text || '').replace(/^\/\S+\s*/, '').trim();
const isAdmin = (ctx) => admins.includes(String(ctx.from.id));

// Outils pour trouver l'ID d'un groupe ou d'une chaîne privée (à utiliser une fois)
bot.command('chatid', (ctx) => {
  if (ctx.chat.type !== 'private') return ctx.reply(`ID de ce chat : ${ctx.chat.id}`);
});
bot.on('channel_post', (ctx) => {
  if ((ctx.channelPost?.text || '').startsWith('/chatid')) return ctx.reply(`ID de cette chaîne : ${ctx.chat.id}`);
});
// Paiement Telegram Stars : doit répondre vite, avant la vérification des membres
bot.on('pre_checkout_query', (ctx) => ctx.answerPreCheckoutQuery(true));

const gateKeyboard = Markup.inlineKeyboard([
  [Markup.button.url('📢 Rejoindre la chaîne', CHANNEL_URL)],
  [Markup.button.url('💬 Rejoindre le groupe', GROUP_URL)],
  [Markup.button.callback('✅ J’ai rejoint, vérifier', 'check')],
]);
const gateText = 'Bienvenue sur BIOZONE 👋\n\nPour utiliser le bot, rejoins d’abord notre chaîne et notre groupe, puis appuie sur « Vérifier ».';
const openKb = () => (PUBLIC ? Markup.inlineKeyboard([[Markup.button.webApp('🚀 Ouvrir BIOZONE', `${PUBLIC}/app`)]]) : undefined);

const helpText = `📖 Commandes BIOZONE

/creer pseudo : créer ton bio-lien
/nom Ton nom : changer ton nom affiché
/bio Ta bio : changer ta description
/lien Titre | https://... : ajouter un lien
/liens : voir tes liens
/supprimer 2 : supprimer le lien n°2
/profil : voir ton profil et ton lien
/modeles : voir les 40 modèles
/modele id : utiliser un modèle que tu possèdes
/acheter id : acheter un modèle premium
/solde : voir ton solde de pièces
/recharge : recharger avec des Telegram Stars
/aide : afficher cette aide

Site : ${PUBLIC || 'ton-site'}/app`;

bot.use(async (ctx, next) => {
  if (!ctx.from || ctx.chat?.type !== 'private') return;
  await ensureUser(ctx.from.id, ctx.from.first_name);
  const text = ctx.message?.text || '';
  if (text.startsWith('/start') || ctx.callbackQuery?.data === 'check' || ctx.message?.successful_payment) return next();
  if (await joinedId(ctx.from.id)) return next();
  return ctx.reply(gateText, gateKeyboard);
});

bot.start(async (ctx) => {
  if (!(await joinedId(ctx.from.id))) return ctx.reply(gateText, gateKeyboard);
  return ctx.reply(`✅ Bienvenue ${ctx.from.first_name} !\n\n${helpText}`, openKb());
});

bot.action('check', async (ctx) => {
  if (await joinedId(ctx.from.id)) {
    await ctx.answerCbQuery('Vérification réussie ✅');
    return ctx.editMessageText(`✅ C’est bon, tu peux utiliser BIOZONE !\n\n${helpText}`, openKb());
  }
  return ctx.answerCbQuery('Tu n’as pas encore rejoint la chaîne et le groupe.', { show_alert: true });
});

bot.command('aide', (ctx) => ctx.reply(helpText));
bot.command('help', (ctx) => ctx.reply(helpText));

async function needProfile(ctx) {
  const u = await getUser(ctx.from.id);
  if (!u?.username) {
    await ctx.reply('Crée d’abord ton bio-lien avec : /creer pseudo');
    return null;
  }
  return u;
}

bot.command('creer', async (ctx) => {
  const p = (arg(ctx)[0] || '').toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(p)) return ctx.reply('Usage : /creer pseudo\n(3 à 20 caractères : a-z, 0-9 et _)');
  const taken = await q('SELECT 1 FROM users WHERE username=$1 AND tg_id<>$2', [p, ctx.from.id]);
  if (taken.rowCount) return ctx.reply('Ce pseudo est déjà pris, essaie un autre.');
  await q('UPDATE users SET username=$1, display_name=COALESCE(display_name,$3) WHERE tg_id=$2', [p, ctx.from.id, ctx.from.first_name || p]);
  return ctx.reply(`✅ Ton bio-lien est prêt :\n${PUBLIC}/u/${p}\n\nAjoute des liens avec /lien Titre | https://...`);
});

bot.command('nom', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const t = argText(ctx).slice(0, 40);
  if (!t) return ctx.reply('Usage : /nom Ton nom');
  await q('UPDATE users SET display_name=$1 WHERE tg_id=$2', [t, u.tg_id]);
  return ctx.reply('✅ Nom mis à jour.');
});

bot.command('bio', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const t = argText(ctx).slice(0, 160);
  if (!t) return ctx.reply('Usage : /bio Ta description (160 caractères max)');
  await q('UPDATE users SET bio=$1 WHERE tg_id=$2', [t, u.tg_id]);
  return ctx.reply('✅ Bio mise à jour.');
});

bot.command('lien', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const [title, url] = argText(ctx).split('|').map((s) => (s || '').trim());
  if (!title || !/^https?:\/\/\S+$/i.test(url || '')) return ctx.reply('Usage : /lien Titre | https://exemple.com');
  const c = await q('SELECT COUNT(*)::int AS n FROM links WHERE tg_id=$1', [u.tg_id]);
  if (c.rows[0].n >= 20) return ctx.reply('Limite de 20 liens atteinte.');
  await q('INSERT INTO links (tg_id,title,url) VALUES ($1,$2,$3)', [u.tg_id, title.slice(0, 60), url.slice(0, 500)]);
  return ctx.reply('✅ Lien ajouté.');
});

bot.command('liens', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const r = await q('SELECT title,url FROM links WHERE tg_id=$1 ORDER BY id', [u.tg_id]);
  if (!r.rowCount) return ctx.reply('Aucun lien pour l’instant. Ajoute-en avec /lien Titre | https://...');
  return ctx.reply(r.rows.map((l, i) => `${i + 1}. ${l.title}\n${l.url}`).join('\n\n'), { link_preview_options: { is_disabled: true } });
});

bot.command('supprimer', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const n = parseInt(arg(ctx)[0], 10);
  const r = await q('SELECT id FROM links WHERE tg_id=$1 ORDER BY id', [u.tg_id]);
  if (!n || n < 1 || n > r.rowCount) return ctx.reply('Usage : /supprimer numéro (voir /liens)');
  await q('DELETE FROM links WHERE id=$1', [r.rows[n - 1].id]);
  return ctx.reply('🗑️ Lien supprimé.');
});

bot.command('profil', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  return ctx.reply(
    `👤 ${u.display_name || u.username}${u.verified ? ' ✔️' : ''}\n@${u.username}\n${u.bio || '(pas de bio)'}\n\nModèle : ${TEMPLATES[u.template]?.name || u.template}\nSolde : ${u.coins} pièces\n🔗 ${PUBLIC}/u/${u.username}`
  );
});

bot.command('solde', async (ctx) => {
  const u = await getUser(ctx.from.id);
  return ctx.reply(`🪙 Ton solde : ${u?.coins || 0} pièces\n\nRecharge avec /recharge`);
});

bot.command('modeles', async (ctx) => {
  const owned = await ownedSet(ctx.from.id);
  const free = LIST.filter((t) => !t.premium).map((t) => `• ${t.id} : ${t.name}`).join('\n');
  const prem = LIST.filter((t) => t.premium).map((t) => `• ${t.id} : ${t.name} (${owned.has(t.id) ? '✅ possédé' : t.price + ' 🪙'})`).join('\n');
  return ctx.reply(`🎨 5 modèles gratuits\n${free}\n\n⭐ 35 modèles premium\n${prem}\n\nUtiliser : /modele id\nAcheter : /acheter id\nAperçu visuel : ${PUBLIC}/app/modeles`);
});

bot.command('modele', async (ctx) => {
  const u = await needProfile(ctx);
  if (!u) return;
  const id = arg(ctx)[0] || '';
  const t = TEMPLATES[id];
  if (!t) return ctx.reply('Modèle inconnu. Voir /modeles');
  if (!(await useTemplate(u.tg_id, id))) return ctx.reply(`🔒 Modèle premium. Achète-le avec /acheter ${id} (${t.price} 🪙)`);
  return ctx.reply(`✅ Modèle « ${t.name} » appliqué.`);
});

bot.command('acheter', async (ctx) => {
  const id = arg(ctx)[0] || '';
  const t = TEMPLATES[id];
  if (!t) return ctx.reply('Usage : /acheter id (voir /modeles)');
  if (!t.premium) return ctx.reply('Ce modèle est gratuit, utilise /modele ' + id);
  const r = await buyTemplate(ctx.from.id, id);
  if (!r.ok) return ctx.reply(`❌ ${r.error}\nRecharge avec /recharge`);
  if (r.already) return ctx.reply('Tu possèdes déjà ce modèle. Utilise /modele ' + id);
  return ctx.reply(`🎉 « ${t.name} » acheté ! Solde : ${r.coins} 🪙\nApplique-le avec /modele ${id}`);
});

bot.command('recharge', (ctx) =>
  ctx.reply(
    '🪙 Recharge ton solde avec des Telegram Stars :',
    Markup.inlineKeyboard(Object.entries(PACKS).map(([k, p]) => [Markup.button.callback(`⭐ ${p.stars} Stars → ${p.coins} pièces`, `pack:${k}`)]))
  )
);
bot.action(/^pack:(\w+)$/, async (ctx) => {
  const p = PACKS[ctx.match[1]];
  if (!p) return ctx.answerCbQuery('Pack inconnu');
  await ctx.answerCbQuery();
  return ctx.replyWithInvoice({
    title: `${p.coins} pièces BIOZONE`,
    description: 'Recharge de ton solde BIOZONE',
    payload: `pack:${ctx.match[1]}`,
    provider_token: '',
    currency: 'XTR',
    prices: [{ label: 'Pièces', amount: p.stars }],
  });
});
bot.on('successful_payment', async (ctx) => {
  const pay = ctx.message.successful_payment;
  const p = PACKS[(pay.invoice_payload || '').split(':')[1]];
  if (!p) return;
  const r = await q('UPDATE users SET coins=coins+$1 WHERE tg_id=$2 RETURNING coins', [p.coins, ctx.from.id]);
  console.log('PAIEMENT', ctx.from.id, pay.telegram_payment_charge_id, p.coins);
  return ctx.reply(`✅ Paiement reçu : +${p.coins} pièces. Solde : ${r.rows[0].coins} 🪙`);
});

/* Administration */
bot.command('stats', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const r = await q('SELECT COUNT(*)::int AS u, COUNT(username)::int AS p, COUNT(*) FILTER (WHERE verified)::int AS v FROM users');
  const l = await q('SELECT COUNT(*)::int AS n FROM links');
  const a = await q('SELECT COUNT(*)::int AS n, COALESCE(SUM(price),0)::int AS s FROM purchases');
  return ctx.reply(`📊 Utilisateurs : ${r.rows[0].u}\nProfils créés : ${r.rows[0].p}\nCertifiés : ${r.rows[0].v}\nLiens : ${l.rows[0].n}\nAchats : ${a.rows[0].n} (${a.rows[0].s} 🪙)`);
});
bot.command('certifier', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const p = (arg(ctx)[0] || '').toLowerCase();
  const r = await q('UPDATE users SET verified=TRUE WHERE username=$1', [p]);
  return ctx.reply(r.rowCount ? `✔️ ${p} est certifié.` : 'Pseudo introuvable.');
});
bot.command('decertifier', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const p = (arg(ctx)[0] || '').toLowerCase();
  const r = await q('UPDATE users SET verified=FALSE WHERE username=$1', [p]);
  return ctx.reply(r.rowCount ? `${p} n’est plus certifié.` : 'Pseudo introuvable.');
});
bot.command('credit', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const [p, nStr] = arg(ctx);
  const n = parseInt(nStr, 10);
  if (!p || !n) return ctx.reply('Usage : /credit pseudo montant');
  const r = await q('UPDATE users SET coins=GREATEST(coins+$1,0) WHERE username=$2 RETURNING tg_id,coins', [n, p.toLowerCase()]);
  if (!r.rowCount) return ctx.reply('Pseudo introuvable.');
  ctx.telegram.sendMessage(r.rows[0].tg_id, `🪙 ${n > 0 ? '+' : ''}${n} pièces. Nouveau solde : ${r.rows[0].coins}`).catch(() => {});
  return ctx.reply(`✅ ${p} : solde ${r.rows[0].coins} pièces.`);
});
bot.command('offrir', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const [p, id] = arg(ctx);
  if (!p || !TEMPLATES[id]) return ctx.reply('Usage : /offrir pseudo id_modele');
  const u = await q('SELECT tg_id FROM users WHERE username=$1', [p.toLowerCase()]);
  if (!u.rowCount) return ctx.reply('Pseudo introuvable.');
  await q('INSERT INTO purchases (tg_id,template,price) VALUES ($1,$2,0) ON CONFLICT DO NOTHING', [u.rows[0].tg_id, id]);
  ctx.telegram.sendMessage(u.rows[0].tg_id, `🎁 Le modèle « ${TEMPLATES[id].name} » t’a été offert ! /modele ${id}`).catch(() => {});
  return ctx.reply(`🎁 Modèle ${id} offert à ${p}.`);
});

bot.catch((err) => console.error('Erreur bot', err));

/* ------------------------------------------------------------------ */
/*  SITE : styles et composants                                        */
/* ------------------------------------------------------------------ */
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const baseCss = `
:root{--blue:#2563EB;--blue-d:#1D4ED8;--pink:#EC4899;--ink:#0F172A;--mut:#64748B;--bg:#fff;--soft:#EEF3FF}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}body{margin:0;font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:var(--bg)}
a{color:inherit;text-decoration:none}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:14px 22px;border-radius:999px;font-weight:600;border:0;cursor:pointer;font-size:16px;font-family:inherit;transition:transform .15s,box-shadow .15s}
.btn:hover{transform:translateY(-2px)}
.btn-blue{background:var(--blue);color:#fff;box-shadow:0 8px 20px rgba(37,99,235,.3)}
.btn-pink{background:var(--pink);color:#fff;box-shadow:0 8px 20px rgba(236,72,153,.3)}
.btn-ghost{background:var(--soft);color:var(--blue)}
.btn-red{background:#FEE2E2;color:#B91C1C}
@keyframes up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
`;

const shellCss = `
body{background:#F7F9FF}
.app{max-width:520px;margin:0 auto;padding:76px 16px 110px}
.top{position:fixed;top:0;left:0;right:0;z-index:20;background:rgba(255,255,255,.92);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border-bottom:1px solid #E5EAFB}
.top-in{max-width:520px;margin:0 auto;height:60px;padding:0 16px;display:flex;align-items:center;justify-content:space-between}
.pill{display:inline-flex;align-items:center;gap:6px;background:var(--soft);color:var(--blue);padding:8px 12px;border-radius:999px;font-weight:700;font-size:14px}
.iconbtn{width:40px;height:40px;border-radius:50%;border:0;background:var(--soft);color:var(--ink);display:grid;place-items:center;cursor:pointer}
.menu{position:absolute;right:16px;top:64px;background:#fff;border-radius:18px;box-shadow:0 16px 40px rgba(15,23,42,.18);padding:8px;min-width:230px;display:none}
.menu.open{display:block;animation:up .2s both}
.menu a{display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:12px;font-weight:600}
.menu a:hover{background:var(--soft)}
.nav{position:fixed;left:0;right:0;bottom:0;z-index:20;padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:linear-gradient(rgba(247,249,255,0),rgba(247,249,255,.96) 35%)}
.nav-in{max-width:520px;margin:0 auto;background:#fff;border-radius:999px;box-shadow:0 10px 30px rgba(15,23,42,.14);padding:8px;display:flex;justify-content:space-around}
.nav a{display:flex;align-items:center;gap:8px;padding:12px 18px;border-radius:999px;color:var(--mut);font-weight:700;font-size:14px;transition:all .2s}
.nav a span{display:none}
.nav a.on{background:var(--blue);color:#fff;box-shadow:0 6px 16px rgba(37,99,235,.35)}.nav a.on span{display:inline}
.card{background:#fff;border:1px solid #E5EAFB;border-radius:22px;padding:18px;margin-bottom:14px;box-shadow:0 6px 18px rgba(37,99,235,.06);animation:up .4s both}
.hero{background:linear-gradient(135deg,var(--blue),var(--pink));color:#fff;border:0;box-shadow:0 14px 30px rgba(37,99,235,.28)}
h2.t{margin:4px 0 14px;font-size:22px}h3.t{margin:0 0 12px;font-size:16px}
input.f,textarea.f{width:100%;padding:13px 14px;border-radius:14px;border:1.5px solid #CBD5E1;font:inherit;margin-bottom:10px;background:#fff;color:var(--ink)}
input.f:focus,textarea.f:focus{outline:none;border-color:var(--blue)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.tabs{display:flex;gap:8px;margin-bottom:14px;overflow-x:auto}
.tab{padding:9px 16px;border-radius:999px;background:var(--soft);color:var(--blue);font-weight:700;border:0;cursor:pointer;font:inherit;font-weight:700;white-space:nowrap}
.tab.on{background:var(--blue);color:#fff}
.tag{font-size:11px;font-weight:800;padding:3px 8px;border-radius:999px;white-space:nowrap}
.tag.free{background:#DCFCE7;color:#166534}.tag.pro{background:#FCE7F3;color:#BE185D}.tag.use{background:#DBEAFE;color:#1D4ED8}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.mut{color:var(--mut)}
.toast{position:fixed;left:50%;bottom:104px;transform:translateX(-50%);background:#0F172A;color:#fff;padding:12px 18px;border-radius:999px;font-weight:600;opacity:0;pointer-events:none;transition:opacity .2s;z-index:50;max-width:90%;text-align:center}
.toast.show{opacity:1}
details{border-bottom:1px solid #EEF2FF;padding:12px 0}summary{font-weight:700;cursor:pointer}details p{margin:8px 0 0;color:var(--mut)}
`;

const P = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.5h4a1.8 1.8 0 0 1 0 3.6h-3a1.8 1.8 0 0 0 0 3.6h4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  send: '<path d="M21 3 3 10.5l6 2.5 2.5 6z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>',
  arrow: '<path d="M7 17 17 7M8 7h9v9"/>',
};
const ic = (n, s = 22) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
const BADGE =
  '<svg width="22" height="22" viewBox="0 0 24 24" aria-label="Certifié"><path fill="#1D9BF0" d="M12 1.5l2.6 1.9 3.2-.2 1 3 2.7 1.8-.9 3.1.9 3.1-2.7 1.8-1 3-3.2-.2L12 22.5l-2.6-1.9-3.2.2-1-3-2.7-1.8.9-3.1-.9-3.1 2.7-1.8 1-3 3.2.2z"/><path d="m8 12.2 2.8 2.8L16.2 9.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TGICON =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M21.5 3.3 2.7 10.6c-1.3.5-1.3 1.2-.2 1.5l4.8 1.5 1.8 5.5c.2.6.4.8.8.8.4 0 .6-.2.9-.5l2.3-2.2 4.8 3.5c.9.5 1.5.2 1.7-.8L22.9 4.9c.3-1.3-.5-1.9-1.4-1.6zM8.6 13.3l9.6-6c.5-.3.9-.1.6.2l-7.9 7.1-.3 3.3z"/></svg>';

function page(title, body, extraCss = '') {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title><script src="https://telegram.org/js/telegram-web-app.js"></script><style>${baseCss}${extraCss}</style></head><body>${body}</body></html>`;
}

const clientJs = `
const $=i=>document.getElementById(i);
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2400)}
async function api(method,url,body){const r=await fetch(url,{method:method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});let d={};try{d=await r.json()}catch(e){}return {ok:r.ok,d:d}}
$('mb').onclick=function(e){e.stopPropagation();$('menu').classList.toggle('open')};
document.addEventListener('click',function(){$('menu').classList.remove('open')});
try{Telegram.WebApp.ready();Telegram.WebApp.expand()}catch(e){}
function copyText(t){if(navigator.clipboard){navigator.clipboard.writeText(t).then(function(){toast('Lien copié ✅')})}else{toast(t)}}
`;

function shell(active, title, inner, u) {
  const nav = [
    ['home', '/app', 'Accueil', 'home'],
    ['models', '/app/modeles', 'Modèles', 'grid'],
    ['profil', '/app/profil', 'Profil', 'user'],
  ];
  return page(
    `${title} · BIOZONE`,
    `<header class="top"><div class="top-in">
      <a href="/app" style="font-weight:800;font-size:20px;letter-spacing:-.5px"><span style="color:var(--blue)">BIO</span><span style="color:var(--pink)">ZONE</span></a>
      <div style="display:flex;gap:10px;align-items:center">
        <a class="pill" href="/app/profil" aria-label="Solde">${ic('coin', 16)}<span id="coins">${u.coins}</span></a>
        <button class="iconbtn" id="mb" aria-label="Menu">${ic('menu')}</button>
      </div></div>
      <div class="menu" id="menu">
        <a href="/app/parametres">${ic('gear', 20)} Paramètres</a>
        <a href="/app/parametres#faq">${ic('help', 20)} Aide et questions</a>
        <a href="https://t.me/${esc(BOT_USER)}">${ic('send', 20)} Ouvrir le bot</a>
        <a href="/deconnexion" style="color:#B91C1C">${ic('out', 20)} Se déconnecter</a>
      </div></header>
    <script>${clientJs}</script>
    <main class="app">${inner}</main>
    <nav class="nav"><div class="nav-in">${nav
      .map(([k, href, label, icon]) => `<a href="${href}" class="${active === k ? 'on' : ''}">${ic(icon)}<span>${label}</span></a>`)
      .join('')}</div></nav>
    <div class="toast" id="toast"></div>`,
    shellCss
  );
}

/* Rendu d'un profil public (aussi utilisé pour l'aperçu des modèles) */
function renderProfile(p, tplId, opts = {}) {
  const t = TEMPLATES[tplId] || TEMPLATES.classic;
  const name = p.display_name || p.username;
  const initial = esc((name || '?')[0] || '?').toUpperCase();
  const ls = p.links || [];
  return page(
    `${name} · BIOZONE`,
    `${opts.preview ? `<div style="position:fixed;top:0;left:0;right:0;background:#0F172A;color:#fff;text-align:center;padding:12px;font-size:14px;z-index:30">Aperçu : ${esc(t.name)} · <a href="/app/modeles" style="text-decoration:underline">Retour aux modèles</a></div>` : ''}
    <main style="max-width:480px;margin:0 auto;padding:${opts.preview ? 76 : 48}px 18px 48px;text-align:center">
      <div class="av" style="width:96px;height:96px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;color:#fff;font-size:38px;font-weight:700;border:4px solid rgba(255,255,255,.9);box-shadow:0 10px 24px rgba(0,0,0,.18);animation:up .5s both">${initial}</div>
      <h1 style="margin:0;font-size:26px;display:flex;gap:6px;justify-content:center;align-items:center;animation:up .5s .05s both">${esc(name)}${p.verified ? BADGE : ''}</h1>
      <div class="mut" style="margin:4px 0 10px;animation:up .5s .1s both">@${esc(p.username)}</div>
      <p style="margin:0 0 26px;animation:up .5s .15s both">${esc(p.bio)}</p>
      ${ls.length
        ? ls.map((l, i) => `<a class="lk" href="${opts.preview ? '#' : esc(l.url)}" ${opts.preview ? '' : 'target="_blank" rel="noopener nofollow"'} style="display:flex;justify-content:space-between;align-items:center;padding:16px 20px;margin-bottom:12px;font-weight:600;transition:transform .15s,border-color .15s;animation:up .5s ${(0.2 + i * 0.05).toFixed(2)}s both"><span>${esc(l.title)}</span>${ic('arrow', 18)}</a>`).join('')
        : '<p class="mut">Aucun lien pour l’instant.</p>'}
      <footer class="mut" style="margin-top:36px;font-size:13px">Créé avec <a href="/" class="acc" style="font-weight:700">BIOZONE</a></footer>
    </main>`,
    tplCss(t)
  );
}

/* ------------------------------------------------------------------ */
/*  SITE : pages publiques                                             */
/* ------------------------------------------------------------------ */
app.get('/', (req, res) => {
  res.send(
    page(
      'BIOZONE',
      `<main style="max-width:760px;margin:0 auto;padding:56px 20px;text-align:center;animation:up .6s both">
      <div style="font-size:34px;font-weight:800;letter-spacing:-1px"><span style="color:var(--blue)">BIO</span><span style="color:var(--pink)">ZONE</span></div>
      <h1 style="font-size:clamp(32px,7vw,54px);line-height:1.1;margin:28px 0 14px;letter-spacing:-1.5px">Un seul lien pour tout ce que tu es.</h1>
      <p class="mut" style="font-size:18px;max-width:520px;margin:0 auto 32px">Crée ton bio-link depuis Telegram en quelques secondes, choisis parmi 40 modèles et partage-le partout.</p>
      <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap">
        <a class="btn btn-blue" href="https://t.me/${esc(BOT_USER)}">${TGICON} Ouvrir le bot</a>
        <a class="btn btn-ghost" href="/app">Mon espace</a>
      </div>
      <section style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px;margin-top:64px;text-align:left">
        ${['Bio-link en 1 commande|Tape /creer pseudo dans le bot.', '40 modèles|5 gratuits et 35 premium à débloquer.', 'Certification|Un badge bleu pour les profils vérifiés.']
          .map((s) => { const [a, b] = s.split('|'); return `<div style="background:var(--soft);border-radius:20px;padding:20px"><div style="color:var(--pink);margin-bottom:8px">${ic('link', 20)}</div><b>${a}</b><p class="mut" style="margin:6px 0 0">${b}</p></div>`; })
          .join('')}
      </section></main>`
    )
  );
});

app.get('/u/:username', ah(async (req, res) => {
  const r = await q('SELECT * FROM users WHERE username=$1', [String(req.params.username).toLowerCase()]);
  const u = r.rows[0];
  if (!u) return res.status(404).send(page('Introuvable', '<main style="text-align:center;padding:80px 20px"><h1>Profil introuvable</h1><a class="btn btn-blue" href="/">Accueil</a></main>'));
  u.links = (await q('SELECT title,url FROM links WHERE tg_id=$1 ORDER BY id', [u.tg_id])).rows;
  res.send(renderProfile(u, u.template));
}));

app.get('/apercu/:id', (req, res) => {
  const t = TEMPLATES[req.params.id];
  if (!t) return res.redirect('/app/modeles');
  res.send(
    renderProfile(
      {
        display_name: 'Ton Nom',
        username: 'tonpseudo',
        bio: 'Créateur · Voyageur · Passionné',
        verified: true,
        links: [{ title: 'Mon Instagram', url: '#' }, { title: 'Ma chaîne YouTube', url: '#' }, { title: 'Me contacter', url: '#' }],
      },
      t.id,
      { preview: true }
    )
  );
});

/* ------------------------------------------------------------------ */
/*  Connexion : code Telegram (6 chiffres, 30 s) ou Mini App           */
/* ------------------------------------------------------------------ */
const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('hex');
function sessionCookie(id) {
  const exp = Date.now() + 30 * 864e5;
  const p = `${id}.${exp}`;
  return `bz=${p}.${sign(p)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${30 * 86400}`;
}
function readSession(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)bz=([^;]+)/);
  if (!m) return null;
  const [id, exp, sig] = m[1].split('.');
  if (!id || !exp || !sig || Date.now() > Number(exp)) return null;
  const good = sign(`${id}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  return id;
}
function checkInitData(initData) {
  try {
    const p = new URLSearchParams(initData);
    const hash = p.get('hash');
    if (!hash) return null;
    p.delete('hash');
    const str = [...p.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const calc = crypto.createHmac('sha256', secret).update(str).digest('hex');
    if (calc !== hash) return null;
    if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return null;
    return JSON.parse(p.get('user'));
  } catch (e) {
    return null;
  }
}

app.get('/connexion', (req, res) => {
  res.send(
    page(
      'Connexion · BIOZONE',
      `<main style="max-width:400px;margin:0 auto;padding:60px 20px;text-align:center">
      <div style="font-size:28px;font-weight:800"><span style="color:var(--blue)">BIO</span><span style="color:var(--pink)">ZONE</span></div>
      <h2 style="margin:24px 0 6px">Connexion</h2>
      <p class="mut" style="margin:0 0 22px">Entre ton ID Telegram. Un code à 6 chiffres t’est envoyé par le bot.</p>
      <div id="s1"><input id="tg" inputmode="numeric" placeholder="Ton ID Telegram" style="width:100%;padding:14px;border-radius:14px;border:1.5px solid #CBD5E1;font-size:16px;margin-bottom:12px">
      <button class="btn btn-blue" style="width:100%" onclick="req()">Recevoir le code</button>
      <p class="mut" style="font-size:13px">Ton ID s’obtient avec @userinfobot. Démarre d’abord @${esc(BOT_USER)} et rejoins la chaîne et le groupe.</p></div>
      <div id="s2" style="display:none"><input id="code" inputmode="numeric" maxlength="6" placeholder="000000" style="width:100%;padding:14px;border-radius:14px;border:1.5px solid #CBD5E1;font-size:24px;letter-spacing:8px;text-align:center;margin-bottom:12px">
      <button class="btn btn-pink" style="width:100%" onclick="ver()">Valider</button>
      <p id="t" class="mut"></p></div>
      <p id="m" style="color:#DC2626;min-height:20px"></p></main>
      <script>
      let timer;const $=i=>document.getElementById(i);
      async function post(u,b){const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});let d={};try{d=await r.json()}catch(e){}return {ok:r.ok,d:d}}
      async function req(){$('m').textContent='';const x=await post('/api/login/request',{tg_id:$('tg').value.trim()});
        if(!x.ok){$('m').textContent=x.d.error||'Erreur';return}
        $('s1').style.display='none';$('s2').style.display='block';let s=30;$('t').textContent='Le code expire dans '+s+' s';
        clearInterval(timer);timer=setInterval(function(){s--;$('t').textContent=s>0?'Le code expire dans '+s+' s':'Code expiré. Recharge la page.';if(s<=0)clearInterval(timer)},1000)}
      async function ver(){const x=await post('/api/login/verify',{tg_id:$('tg').value.trim(),code:$('code').value.trim()});
        if(x.ok)location.href='/app';else $('m').textContent=x.d.error||'Erreur'}
      (async function(){try{const w=Telegram.WebApp;if(w&&w.initData){const x=await post('/api/login/webapp',{initData:w.initData});if(x.ok){location.href='/app'}else{$('m').textContent=x.d.error||''}}}catch(e){}})();
      </script>`
    )
  );
});

app.post('/api/login/request', ah(async (req, res) => {
  const id = String(req.body.tg_id || '');
  if (!/^\d{5,15}$/.test(id)) return res.status(400).json({ error: 'ID Telegram invalide.' });
  const u = await getUser(id);
  if (!u) return res.status(404).json({ error: 'Démarre d’abord le bot @' + BOT_USER + '.' });
  if (!(await joinedId(id))) return res.status(403).json({ error: 'Rejoins d’abord la chaîne et le groupe via le bot.' });
  const prev = await q('SELECT expires_at FROM login_codes WHERE tg_id=$1', [id]);
  if (prev.rowCount && new Date(prev.rows[0].expires_at) - Date.now() > 20000)
    return res.status(429).json({ error: 'Patiente quelques secondes avant de redemander un code.' });
  const code = String(crypto.randomInt(100000, 1000000));
  await q(
    `INSERT INTO login_codes (tg_id, code, expires_at, attempts) VALUES ($1,$2, NOW() + INTERVAL '30 seconds', 0)
     ON CONFLICT (tg_id) DO UPDATE SET code=$2, expires_at=NOW() + INTERVAL '30 seconds', attempts=0`,
    [id, code]
  );
  try {
    await bot.telegram.sendMessage(id, `🔐 Ton code BIOZONE : ${code}\n\nIl expire dans 30 secondes. Ne le partage avec personne.`);
  } catch (e) {
    return res.status(400).json({ error: 'Impossible d’envoyer le code. Vérifie que tu as démarré le bot.' });
  }
  res.json({ ok: true });
}));

app.post('/api/login/verify', ah(async (req, res) => {
  const id = String(req.body.tg_id || '');
  const code = String(req.body.code || '');
  const r = await q('SELECT * FROM login_codes WHERE tg_id=$1', [id]);
  const c = r.rows[0];
  if (!c || new Date(c.expires_at) < new Date()) return res.status(400).json({ error: 'Code expiré. Demande-en un nouveau.' });
  if (c.attempts >= 5) {
    await q('DELETE FROM login_codes WHERE tg_id=$1', [id]);
    return res.status(429).json({ error: 'Trop d’essais. Demande un nouveau code.' });
  }
  if (c.code !== code) {
    await q('UPDATE login_codes SET attempts=attempts+1 WHERE tg_id=$1', [id]);
    return res.status(400).json({ error: 'Code incorrect.' });
  }
  await q('DELETE FROM login_codes WHERE tg_id=$1', [id]);
  res.setHeader('Set-Cookie', sessionCookie(id));
  res.json({ ok: true });
}));

app.post('/api/login/webapp', ah(async (req, res) => {
  const tu = checkInitData(String(req.body.initData || ''));
  if (!tu?.id) return res.status(401).json({ error: 'Connexion Telegram invalide.' });
  await ensureUser(tu.id, tu.first_name);
  if (!(await joinedId(tu.id))) return res.status(403).json({ error: 'Rejoins d’abord la chaîne et le groupe via le bot.' });
  res.setHeader('Set-Cookie', sessionCookie(tu.id));
  res.json({ ok: true });
}));

app.get('/deconnexion', (req, res) => {
  res.setHeader('Set-Cookie', 'bz=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  res.redirect('/');
});

/* ------------------------------------------------------------------ */
/*  Espace utilisateur : Accueil / Modèles / Profil / Paramètres       */
/* ------------------------------------------------------------------ */
const auth = ah(async (req, res, next) => {
  const id = readSession(req);
  const u = id && (await getUser(id));
  if (!u) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Session expirée, reconnecte-toi.' });
    return res.redirect('/connexion');
  }
  req.user = u;
  next();
});

app.get('/dashboard', (req, res) => res.redirect('/app'));

app.get('/app', auth, ah(async (req, res) => {
  const u = req.user;
  const ls = (await q('SELECT id,title,url FROM links WHERE tg_id=$1 ORDER BY id', [u.tg_id])).rows;
  const link = u.username ? `${PUBLIC}/u/${u.username}` : '';
  const inner = `
    <div class="card hero">
      <div style="opacity:.85;font-size:14px">Bonjour,</div>
      <div style="font-size:24px;font-weight:800;display:flex;gap:6px;align-items:center">${esc(u.display_name || u.first_name || 'toi')}${u.verified ? BADGE : ''}</div>
      <div class="row" style="margin-top:16px">
        <div><div style="opacity:.85;font-size:13px">Solde</div><b style="font-size:24px">${u.coins} pièces</b></div>
        <a class="btn" style="background:#fff;color:var(--blue);padding:10px 16px;font-size:14px" href="https://t.me/${esc(BOT_USER)}">Recharger</a>
      </div>
      <div style="opacity:.85;font-size:12px;margin-top:10px">Pour recharger : tape /recharge dans le bot.</div>
    </div>
    ${u.username
      ? `<div class="card"><h3 class="t">Ton bio-lien</h3>
         <div style="background:var(--soft);padding:12px 14px;border-radius:14px;word-break:break-all;font-weight:600;color:var(--blue)">${esc(link)}</div>
         <div style="display:flex;gap:10px;margin-top:12px">
           <button class="btn btn-blue" style="flex:1;padding:12px" data-url="${esc(link)}" onclick="copyText(this.dataset.url)">${ic('copy', 18)} Copier</button>
           <a class="btn btn-ghost" style="flex:1;padding:12px" href="/u/${esc(u.username)}">${ic('eye', 18)} Voir</a>
         </div></div>`
      : `<div class="card"><h3 class="t">Choisis ton pseudo</h3>
         <p class="mut" style="margin-top:0">3 à 20 caractères : a-z, 0-9 et _. Il sera dans ton lien.</p>
         <input class="f" id="un" placeholder="monpseudo" maxlength="20" autocapitalize="none">
         <button class="btn btn-pink" style="width:100%" onclick="setUser()">Créer mon bio-lien</button></div>`}
    <div class="card"><h3 class="t">Mes liens (${ls.length}/20)</h3>
      ${ls.map((l) => `<div class="row" style="padding:10px 0;border-bottom:1px solid #EEF2FF"><div style="min-width:0"><b>${esc(l.title)}</b><br><small class="mut" style="word-break:break-all">${esc(l.url)}</small></div><button class="iconbtn" aria-label="Supprimer" style="color:#B91C1C;flex:none" onclick="delLink(${l.id})">${ic('trash', 18)}</button></div>`).join('') || '<p class="mut" style="margin-top:0">Aucun lien pour l’instant.</p>'}
      <div style="margin-top:14px"><input class="f" id="lt" placeholder="Titre (ex. Mon Instagram)" maxlength="60"><input class="f" id="lu" placeholder="https://..." inputmode="url" autocapitalize="none">
      <button class="btn btn-blue" style="width:100%" onclick="addLink()">${ic('plus', 18)} Ajouter le lien</button></div>
    </div>
    <script>
    async function setUser(){const x=await api('POST','/api/me/username',{username:$('un').value});if(x.ok)location.reload();else toast(x.d.error||'Erreur')}
    async function addLink(){const x=await api('POST','/api/me/links',{title:$('lt').value,url:$('lu').value});if(x.ok)location.reload();else toast(x.d.error||'Erreur')}
    async function delLink(id){if(!confirm('Supprimer ce lien ?'))return;const x=await api('DELETE','/api/me/links/'+id);if(x.ok)location.reload();else toast(x.d.error||'Erreur')}
    </script>`;
  res.send(shell('home', 'Accueil', inner, u));
}));

app.get('/app/modeles', auth, ah(async (req, res) => {
  const u = req.user;
  const owned = await ownedSet(u.tg_id);
  const cards = LIST.map((t) => {
    const mine = !t.premium || owned.has(t.id);
    const using = u.template === t.id;
    const rad = RADIUS[t.style] || '18px';
    const barBg = t.style === 'outline' ? 'transparent' : t.dark ? 'rgba(255,255,255,.12)' : 'rgba(255,255,255,.9)';
    const barBd = t.style === 'outline' ? `2px solid ${t.accent}` : `1px solid ${t.dark ? 'rgba(255,255,255,.2)' : 'rgba(15,23,42,.08)'}`;
    const action = using
      ? '<span class="tag use">Utilisé</span>'
      : mine
        ? `<button class="btn btn-blue" style="padding:8px 14px;font-size:13px" onclick="useT('${t.id}')">Utiliser</button>`
        : `<button class="btn btn-pink" style="padding:8px 14px;font-size:13px" onclick="buyT('${t.id}',${t.price},'${esc(t.name)}')">${ic('coin', 14)} ${t.price}</button>`;
    return `<div class="card mc" data-type="${t.premium ? 'pro' : 'free'}" style="padding:12px;margin:0">
      <div style="height:104px;border-radius:14px;background:linear-gradient(160deg,${t.c1},${t.c2});display:flex;flex-direction:column;gap:7px;justify-content:center;padding:12px">
        <div style="width:26px;height:26px;border-radius:50%;background:${t.accent};margin:0 auto"></div>
        <div style="height:15px;border-radius:${rad};background:${barBg};border:${barBd}"></div>
        <div style="height:15px;border-radius:${rad};background:${barBg};border:${barBd}"></div>
      </div>
      <div class="row" style="margin:10px 0 8px"><b style="font-size:14px">${esc(t.name)}</b><span class="tag ${t.premium ? (mine ? 'use' : 'pro') : 'free'}">${t.premium ? (mine ? 'Possédé' : 'Premium') : 'Gratuit'}</span></div>
      <div class="row"><a class="btn btn-ghost" style="padding:8px 12px;font-size:13px" href="/apercu/${t.id}">Aperçu</a>${action}</div>
    </div>`;
  }).join('');
  const inner = `
    <h2 class="t">Modèles</h2>
    <p class="mut" style="margin-top:-6px">Ton solde : <b id="bal">${u.coins}</b> pièces. Recharge avec /recharge dans le bot.</p>
    <div class="tabs"><button class="tab on" data-f="all">Tous (40)</button><button class="tab" data-f="free">Gratuits (5)</button><button class="tab" data-f="pro">Premium (35)</button></div>
    <div class="grid" id="grid">${cards}</div>
    <script>
    document.querySelectorAll('.tab').forEach(function(b){b.onclick=function(){document.querySelectorAll('.tab').forEach(function(x){x.classList.remove('on')});b.classList.add('on');
      document.querySelectorAll('.mc').forEach(function(c){c.style.display=(b.dataset.f==='all'||c.dataset.type===b.dataset.f)?'':'none'})}});
    async function useT(id){const x=await api('POST','/api/me/template',{id:id});if(x.ok){toast('Modèle appliqué ✅');setTimeout(function(){location.reload()},600)}else toast(x.d.error||'Erreur')}
    async function buyT(id,price,name){if(!confirm('Acheter « '+name+' » pour '+price+' pièces ?'))return;const x=await api('POST','/api/me/buy',{id:id});
      if(x.ok){toast('Modèle acheté 🎉');setTimeout(function(){location.reload()},700)}else toast(x.d.error||'Erreur')}
    </script>`;
  res.send(shell('models', 'Modèles', inner, u));
}));

app.get('/app/profil', auth, ah(async (req, res) => {
  const u = req.user;
  const t = TEMPLATES[u.template] || TEMPLATES.classic;
  const inner = `
    <div class="card" style="text-align:center">
      <div style="width:84px;height:84px;border-radius:50%;margin:0 auto 10px;display:grid;place-items:center;color:#fff;font-size:34px;font-weight:700;background:linear-gradient(135deg,var(--blue),var(--pink))">${esc((u.display_name || u.first_name || '?')[0] || '?').toUpperCase()}</div>
      <div style="font-size:22px;font-weight:800;display:flex;gap:6px;justify-content:center;align-items:center">${esc(u.display_name || u.first_name || '')}${u.verified ? BADGE : ''}</div>
      <div class="mut">${u.username ? '@' + esc(u.username) : 'Pas encore de pseudo'}</div>
      <div style="display:flex;gap:8px;justify-content:center;margin-top:12px;flex-wrap:wrap">
        <span class="tag use">Modèle : ${esc(t.name)}</span><span class="tag ${u.verified ? 'free' : 'pro'}">${u.verified ? 'Certifié ✔' : 'Non certifié'}</span><span class="tag use">${u.coins} pièces</span>
      </div>
    </div>
    <div class="card"><h3 class="t">Modifier mon profil</h3>
      <label class="mut" style="font-size:13px">Nom affiché</label><input class="f" id="dn" maxlength="40" value="${esc(u.display_name || '')}">
      <label class="mut" style="font-size:13px">Bio (160 caractères)</label><textarea class="f" id="bi" rows="3" maxlength="160">${esc(u.bio || '')}</textarea>
      <button class="btn btn-blue" style="width:100%" onclick="saveP()">Enregistrer</button>
    </div>
    ${u.username ? `<a class="btn btn-ghost" style="width:100%" href="/u/${esc(u.username)}">${ic('eye', 18)} Voir mon profil public</a>` : '<p class="mut">Choisis ton pseudo depuis l’accueil pour avoir ton lien public.</p>'}
    <script>async function saveP(){const x=await api('POST','/api/me/profile',{display_name:$('dn').value,bio:$('bi').value});toast(x.ok?'Profil enregistré ✅':(x.d.error||'Erreur'))}</script>`;
  res.send(shell('profil', 'Profil', inner, u));
}));

app.get('/app/parametres', auth, (req, res) => {
  const u = req.user;
  const faq = [
    ['Comment créer mon bio-lien ?', 'Choisis un pseudo depuis l’accueil, ou tape /creer pseudo dans le bot.'],
    ['Comment acheter un modèle premium ?', 'Va dans Modèles, appuie sur le prix. Ton solde de pièces est débité. Tu peux aussi utiliser /acheter id dans le bot.'],
    ['Comment recharger mes pièces ?', 'Tape /recharge dans le bot et paie avec des Telegram Stars. L’administrateur peut aussi te créditer.'],
    ['Pourquoi rejoindre la chaîne et le groupe ?', 'C’est obligatoire pour utiliser BIOZONE et recevoir les nouveautés.'],
    ['Le code de connexion expire vite ?', 'Oui, il est valable 30 secondes pour ta sécurité. Redemande-en un si besoin.'],
  ];
  const inner = `
    <h2 class="t">Paramètres</h2>
    <div class="card"><h3 class="t">Compte</h3>
      <div class="row" style="padding:6px 0"><span class="mut">ID Telegram</span><b>${u.tg_id}</b></div>
      <div class="row" style="padding:6px 0"><span class="mut">Pseudo</span><b>${u.username ? '@' + esc(u.username) : '—'}</b></div>
      <div class="row" style="padding:6px 0"><span class="mut">Langue</span><b>Français</b></div>
    </div>
    <div class="card"><h3 class="t">Bot Telegram</h3>
      <a class="btn btn-blue" style="width:100%" href="https://t.me/${esc(BOT_USER)}">${TGICON} Ouvrir @${esc(BOT_USER)}</a>
      <div style="display:flex;gap:10px;margin-top:10px"><a class="btn btn-ghost" style="flex:1;padding:12px;font-size:14px" href="${esc(CHANNEL_URL)}">Chaîne</a><a class="btn btn-ghost" style="flex:1;padding:12px;font-size:14px" href="${esc(GROUP_URL)}">Groupe</a></div>
    </div>
    <div class="card" id="faq"><h3 class="t">Aide et questions</h3>${faq.map(([a, b]) => `<details><summary>${a}</summary><p>${b}</p></details>`).join('')}</div>
    <a class="btn btn-red" style="width:100%" href="/deconnexion">${ic('out', 18)} Se déconnecter</a>`;
  res.send(shell('', 'Paramètres', inner, u));
});

/* API utilisateur */
app.post('/api/me/username', auth, ah(async (req, res) => {
  const p = String(req.body.username || '').toLowerCase().trim();
  if (!/^[a-z0-9_]{3,20}$/.test(p)) return res.status(400).json({ error: 'Pseudo invalide (3 à 20 caractères : a-z, 0-9, _).' });
  const taken = await q('SELECT 1 FROM users WHERE username=$1 AND tg_id<>$2', [p, req.user.tg_id]);
  if (taken.rowCount) return res.status(400).json({ error: 'Ce pseudo est déjà pris.' });
  await q('UPDATE users SET username=$1, display_name=COALESCE(display_name,$3) WHERE tg_id=$2', [p, req.user.tg_id, req.user.first_name || p]);
  res.json({ ok: true });
}));
app.post('/api/me/profile', auth, ah(async (req, res) => {
  const name = String(req.body.display_name || '').trim().slice(0, 40);
  const bio = String(req.body.bio || '').trim().slice(0, 160);
  if (!name) return res.status(400).json({ error: 'Le nom ne peut pas être vide.' });
  await q('UPDATE users SET display_name=$1, bio=$2 WHERE tg_id=$3', [name, bio, req.user.tg_id]);
  res.json({ ok: true });
}));
app.post('/api/me/links', auth, ah(async (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 60);
  const url = String(req.body.url || '').trim().slice(0, 500);
  if (!title || !/^https?:\/\/\S+$/i.test(url)) return res.status(400).json({ error: 'Titre et lien (https://...) requis.' });
  const c = await q('SELECT COUNT(*)::int AS n FROM links WHERE tg_id=$1', [req.user.tg_id]);
  if (c.rows[0].n >= 20) return res.status(400).json({ error: 'Limite de 20 liens atteinte.' });
  await q('INSERT INTO links (tg_id,title,url) VALUES ($1,$2,$3)', [req.user.tg_id, title, url]);
  res.json({ ok: true });
}));
app.delete('/api/me/links/:id', auth, ah(async (req, res) => {
  await q('DELETE FROM links WHERE id=$1 AND tg_id=$2', [parseInt(req.params.id, 10) || 0, req.user.tg_id]);
  res.json({ ok: true });
}));
app.post('/api/me/template', auth, ah(async (req, res) => {
  const ok = await useTemplate(req.user.tg_id, String(req.body.id || ''));
  if (!ok) return res.status(403).json({ error: 'Modèle non débloqué.' });
  res.json({ ok: true });
}));
app.post('/api/me/buy', auth, ah(async (req, res) => {
  const r = await buyTemplate(req.user.tg_id, String(req.body.id || ''));
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ ok: true, coins: r.coins });
}));

app.get('/healthz', (req, res) => res.send('ok'));
app.use(`/tg/${WEBHOOK_SECRET}`, bot.webhookCallback(`/tg/${WEBHOOK_SECRET}`));

app.use((err, req, res, next) => {
  console.error('Erreur serveur', err);
  if (res.headersSent) return;
  if ((req.path || '').startsWith('/api/')) return res.status(500).json({ error: 'Erreur serveur, réessaie.' });
  res.status(500).send(page('Erreur', '<main style="text-align:center;padding:80px 20px"><h1>Oups, une erreur est survenue</h1><a class="btn btn-blue" href="/">Accueil</a></main>'));
});

/* ------------------------------------------------------------------ */
(async () => {
  await init();
  await bot.telegram.setMyCommands([
    { command: 'start', description: 'Démarrer et vérifier' },
    { command: 'creer', description: 'Créer ton bio-lien' },
    { command: 'lien', description: 'Ajouter un lien' },
    { command: 'liens', description: 'Voir tes liens' },
    { command: 'profil', description: 'Voir ton profil' },
    { command: 'modeles', description: 'Voir les 40 modèles' },
    { command: 'acheter', description: 'Acheter un modèle premium' },
    { command: 'solde', description: 'Voir ton solde' },
    { command: 'recharge', description: 'Recharger avec des Stars' },
    { command: 'aide', description: 'Aide' },
  ]);
  if (PUBLIC) {
    await bot.telegram.setWebhook(`${PUBLIC}/tg/${WEBHOOK_SECRET}`);
    try {
      await bot.telegram.setChatMenuButton({ menuButton: { type: 'web_app', text: 'BIOZONE', web_app: { url: `${PUBLIC}/app` } } });
    } catch (e) {
      console.error('setChatMenuButton', e.message);
    }
  } else bot.launch();
  app.listen(PORT, () => console.log('BIOZONE en ligne sur le port', PORT));
})();
