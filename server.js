// Servidor online do MINE BLOCK BR
// - ID de 8 numeros por jogador
// - pedidos de amizade (enviar / aceitar / recusar), lista de amigos e presenca online
// - fila e salas do Gladiadores X1 (fila, sair_fila, sair_sala, estado, tiro, morri, emote)
// Render: Build "npm install"  |  Start "node server.js"  (usa a porta da variavel PORT)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 9080;
const ARQUIVO = process.env.DATA_FILE || path.join(__dirname, 'dados.json');

// ---------- dados (salvos em arquivo; no Render gratis o arquivo some quando reinicia,
// por isso o jogo tambem manda o ID e a lista de amigos ao entrar e o servidor se recompoe) ----------
let usuarios = {}; // id -> {id, nome, token, perfil, amigos:[], recebidos:[], enviados:[]}
try {
  usuarios = JSON.parse(fs.readFileSync(ARQUIVO, 'utf8'));
} catch (e) { usuarios = {}; }

let salvarTimer = null;
function salvar() {
  if (salvarTimer) return;
  salvarTimer = setTimeout(() => {
    salvarTimer = null;
    fs.writeFile(ARQUIVO, JSON.stringify(usuarios), () => {});
  }, 1500);
}

const online = new Map();   // id -> ws
const fila = [];            // sockets esperando Gladiadores X1
let salas = 0;

// ---------- utilidades ----------
const ID_RE = /^\d{8}$/;
function idValido(x) { return typeof x === 'string' && ID_RE.test(x); }
function limpaNome(n) {
  n = String(n == null ? '' : n).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14);
  return n || 'Jogador';
}
function limpaPerfil(p) {
  const r = { cor: '#3b82f6', estilo: '', equip: {}, rank: 0, nivel: 1 };
  if (!p || typeof p !== 'object') return r;
  if (Number.isInteger(p.rank) && p.rank >= 0 && p.rank <= 10000000) r.rank = p.rank;
  if (Number.isInteger(p.nivel) && p.nivel >= 1 && p.nivel <= 9999) r.nivel = p.nivel;
  if (typeof p.cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.cor)) r.cor = p.cor;
  if (typeof p.estilo === 'string' && /^[a-z_]{0,20}$/.test(p.estilo)) r.estilo = p.estilo;
  if (p.equip && typeof p.equip === 'object') {
    for (const k of ['chapeu', 'rosto', 'camiseta', 'calca', 'chinelo', 'arma']) {
      const v = p.equip[k];
      r.equip[k] = (typeof v === 'string' && /^[a-z0-9_]{0,30}$/.test(v)) ? v : '';
    }
  }
  return r;
}
function novoId() {
  for (let i = 0; i < 1000; i++) {
    const id = String(10000000 + Math.floor(Math.random() * 90000000));
    if (!usuarios[id]) return id;
  }
  throw new Error('sem ids livres');
}
function enviar(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
function enviarId(id, obj) { enviar(online.get(id), obj); }
function sao_amigos(a, b) {
  return !!(usuarios[a] && usuarios[b] && usuarios[a].amigos.includes(b) && usuarios[b].amigos.includes(a));
}
function infoAmigo(id) {
  const u = usuarios[id];
  return { id, nome: u ? u.nome : 'Jogador', online: online.has(id), perfil: u ? u.perfil : limpaPerfil(null) };
}
function avisarAmigos(id) {
  const u = usuarios[id];
  if (!u) return;
  const msg = { tipo: 'amigo_status', amigo: infoAmigo(id) };
  for (const a of u.amigos) if (sao_amigos(id, a)) enviarId(a, msg);
}
function tirar(lista, x) {
  const i = lista.indexOf(x);
  if (i >= 0) lista.splice(i, 1);
}
function fazerAmigos(a, b) {
  const A = usuarios[a], B = usuarios[b];
  if (!A.amigos.includes(b)) A.amigos.push(b);
  if (!B.amigos.includes(a)) B.amigos.push(a);
  for (const [x, y] of [[A, b], [B, a]]) { tirar(x.recebidos, y); tirar(x.enviados, y); }
}

// ---------- entrar ----------
function entrar(ws, m) {
  if (ws.id) return;
  let id = null;
  const token = (typeof m.token === 'string' && m.token.length >= 8 && m.token.length <= 64) ? m.token : null;
  if (!token) { enviar(ws, { tipo: 'erro', msg: 'token invalido' }); return; }
  if (idValido(m.id)) {
    const u = usuarios[m.id];
    if (!u) id = m.id;                 // servidor reiniciou: reaproveita o ID do jogador
    else if (u.token === token) id = m.id;
  }
  if (!id) id = novoId();
  if (!usuarios[id]) usuarios[id] = { id, nome: 'Jogador', token, perfil: limpaPerfil(null), amigos: [], recebidos: [], enviados: [] };
  const u = usuarios[id];
  u.token = token;
  u.nome = limpaNome(m.nome);
  u.perfil = limpaPerfil(m.perfil);

  // se ja estava conectado em outro lugar, derruba a conexao antiga
  const velho = online.get(id);
  if (velho && velho !== ws) { sairGrupo(id); velho.id = null; try { velho.close(4000, 'outra sessao'); } catch (e) {} }
  ws.id = id;
  online.set(id, ws);

  // reconstroi amizades que o jogo lembra (so conta como amigo quando os dois lados confirmam)
  if (Array.isArray(m.amigos)) {
    for (const a of m.amigos.slice(0, 200)) {
      if (idValido(a) && a !== id && usuarios[a] && !u.amigos.includes(a)) u.amigos.push(a);
    }
  }
  salvar();
  enviar(ws, {
    tipo: 'bemvindo', id, nome: u.nome,
    amigos: u.amigos.filter((a) => usuarios[a]).map(infoAmigo),
    pedidos: u.recebidos.filter((a) => usuarios[a]).map((a) => ({ id: a, nome: usuarios[a].nome })),
    enviados: u.enviados.slice(),
  });
  avisarAmigos(id);
}

// ---------- amizades ----------
function pedirAmizade(ws, m) {
  const eu = ws.id;
  const alvo = String(m.id || '').trim();
  const erro = (msg) => enviar(ws, { tipo: 'amizade_erro', msg });
  if (!idValido(alvo)) return erro('O ID precisa ter 8 números.');
  if (alvo === eu) return erro('Esse é o seu próprio ID.');
  const A = usuarios[eu], B = usuarios[alvo];
  if (!B) return erro('ID não encontrado.');
  if (A.amigos.includes(alvo) && B.amigos.includes(eu)) return erro('Vocês já são amigos.');
  if (A.enviados.includes(alvo)) return erro('Você já enviou um pedido para ' + B.nome + '.');
  if (A.recebidos.includes(alvo)) { // a outra pessoa ja tinha me pedido: aceita direto
    return responderPedido(ws, { id: alvo, aceitar: true });
  }
  if (A.enviados.length >= 50) return erro('Muitos pedidos pendentes.');
  A.enviados.push(alvo);
  B.recebidos.push(eu);
  if (B.recebidos.length > 50) B.recebidos.shift();
  salvar();
  enviar(ws, { tipo: 'pedido_enviado', id: alvo, nome: B.nome });
  enviarId(alvo, { tipo: 'pedido_recebido', id: eu, nome: A.nome });
}

function responderPedido(ws, m) {
  const eu = ws.id;
  const de = String(m.id || '');
  const A = usuarios[eu];
  if (!A || !A.recebidos.includes(de) || !usuarios[de]) {
    return enviar(ws, { tipo: 'amizade_erro', msg: 'Pedido não encontrado.' });
  }
  if (m.aceitar) {
    fazerAmigos(eu, de);
    salvar();
    enviar(ws, { tipo: 'amigo_novo', amigo: infoAmigo(de) });
    enviarId(de, { tipo: 'amigo_novo', amigo: infoAmigo(eu) });
  } else {
    tirar(A.recebidos, de);
    tirar(usuarios[de].enviados, eu);
    salvar();
    enviar(ws, { tipo: 'pedido_removido', id: de });
    enviarId(de, { tipo: 'pedido_recusado', id: eu });
  }
}

function removerAmigo(ws, m) {
  const eu = ws.id, outro = String(m.id || '');
  if (!usuarios[outro]) return;
  tirar(usuarios[eu].amigos, outro);
  tirar(usuarios[outro].amigos, eu);
  salvar();
  enviar(ws, { tipo: 'amigo_removido', id: outro });
  enviarId(outro, { tipo: 'amigo_removido', id: eu });
}

// ---------- grupo (festa) ----------
const grupos = new Map();   // gid -> {id, lider, membros:[ids]}
const convites = new Map(); // idDestino -> Map(idDe -> timestamp)
let proxGrupo = 1;
const GRUPO_MAX = 4;
function membroInfo(id) {
  const u = usuarios[id];
  return { id, nome: u ? u.nome : 'Jogador', perfil: u ? u.perfil : limpaPerfil(null) };
}
function enviarGrupo(g) {
  const msg = { tipo: 'grupo', lider: g.lider, membros: g.membros.map(membroInfo) };
  for (const id of g.membros) enviarId(id, msg);
}
function sairGrupo(id) {
  const ws = online.get(id);
  const gid = ws && ws.grupo;
  if (!gid) return;
  ws.grupo = null;
  const g = grupos.get(gid);
  if (g) {
    tirar(g.membros, id);
    if (g.lider === id && g.membros.length) g.lider = g.membros[0];
    if (g.membros.length <= 1) {
      for (const m of g.membros) { const w = online.get(m); if (w) w.grupo = null; enviarId(m, { tipo: 'grupo', lider: '', membros: [] }); }
      grupos.delete(gid);
    } else enviarGrupo(g);
  }
  enviar(ws, { tipo: 'grupo', lider: '', membros: [] });
}
function convidar(ws, m) {
  const eu = ws.id, alvo = String(m.id || '');
  const erro = (msg) => enviar(ws, { tipo: 'amizade_erro', msg });
  if (!sao_amigos(eu, alvo)) return erro('Só dá para convidar amigos.');
  const wa = online.get(alvo);
  if (!wa) return erro('Esse amigo está offline.');
  if (wa.grupo) return erro(usuarios[alvo].nome + ' já está em um grupo.');
  const g = ws.grupo && grupos.get(ws.grupo);
  if (g && g.membros.length >= GRUPO_MAX) return erro('O grupo está cheio.');
  if (!convites.has(alvo)) convites.set(alvo, new Map());
  convites.get(alvo).set(eu, Date.now());
  enviar(ws, { tipo: 'convite_enviado', id: alvo, nome: usuarios[alvo].nome });
  enviar(wa, { tipo: 'convite_recebido', id: eu, nome: usuarios[eu].nome });
}
function responderConvite(ws, m) {
  const eu = ws.id, de = String(m.id || '');
  const mapa = convites.get(eu);
  const t = mapa && mapa.get(de);
  if (!t || Date.now() - t > 120000) {
    if (mapa) mapa.delete(de);
    return enviar(ws, { tipo: 'amizade_erro', msg: 'Convite expirou.' });
  }
  mapa.delete(de);
  const wd = online.get(de);
  if (!m.aceitar) return enviar(wd, { tipo: 'convite_recusado', id: eu, nome: usuarios[eu].nome });
  if (!wd) return enviar(ws, { tipo: 'amizade_erro', msg: 'Quem convidou saiu.' });
  if (ws.grupo) return enviar(ws, { tipo: 'amizade_erro', msg: 'Você já está em um grupo.' });
  let g = wd.grupo && grupos.get(wd.grupo);
  if (!g) {
    g = { id: proxGrupo++, lider: de, membros: [de] };
    grupos.set(g.id, g);
    wd.grupo = g.id;
  }
  if (g.membros.length >= GRUPO_MAX) return enviar(ws, { tipo: 'amizade_erro', msg: 'O grupo está cheio.' });
  g.membros.push(eu);
  ws.grupo = g.id;
  enviarGrupo(g);
}

// ---------- Gladiadores X1 ----------
function sairFila(ws) { tirar(fila, ws); }
function sairSala(ws) {
  const op = ws.oponente;
  ws.oponente = null;
  if (op) {
    op.oponente = null;
    enviar(op, { tipo: 'oponente_saiu' });
  }
}
function entrarFila(ws, m) {
  sairFila(ws);
  sairSala(ws);
  if (m.nome) ws.nomeFila = limpaNome(m.nome);
  const par = fila.find((s) => s !== ws && s.readyState === 1);
  if (!par) { fila.push(ws); return; }
  tirar(fila, par);
  ws.oponente = par; par.oponente = ws;
  salas++;
  const meu = ws.nomeFila || (usuarios[ws.id] && usuarios[ws.id].nome) || 'Jogador';
  const dele = par.nomeFila || (usuarios[par.id] && usuarios[par.id].nome) || 'Jogador';
  enviar(par, { tipo: 'partida', voce: 0, oponente: { nome: meu } });
  enviar(ws, { tipo: 'partida', voce: 1, oponente: { nome: dele } });
}

// visual de cada jogador (personagem e itens equipados), repassado para os outros da sala
function visualSeguro(v) {
  if (!v || typeof v !== 'object') return {};
  const char = typeof v.char === 'string' ? v.char.slice(0, 30) : 'padrao';
  const equip = {};
  if (v.equip && typeof v.equip === 'object') {
    Object.keys(v.equip).slice(0, 20).forEach((k) => {
      const val = v.equip[k];
      if (typeof val === 'string') equip[String(k).slice(0, 20)] = val.slice(0, 60);
    });
  }
  return { char, equip };
}

// ---------- GALPÃO 3x3 online: 6 jogadores, 2 equipes, primeiro a 5 abates ----------
const EQ_TOTAL = 6;
const EQ_META = 5;
let eqFila = [];

function eqSair(ws) {
  eqFila = eqFila.filter((s) => s !== ws);
  const sala = ws.eqSala;
  if (sala) {
    ws.eqSala = null;
    sala.membros = sala.membros.filter((s) => s !== ws);
    sala.membros.forEach((s) => enviar(s, { tipo: 'eq_saiu', de: ws.eqIdx }));
  }
}

function eqEntrar(ws, m) {
  ws.visual = visualSeguro(m.visual);
  sairFila(ws); sairSala(ws); rankSair(ws); csSair(ws); eqSair(ws);
  ws.eqNome = limpaNome(m.nome || 'Jogador');
  eqFila.push(ws);
  if (eqFila.length >= EQ_TOTAL) { eqIniciar(); return; }
  enviar(ws, { tipo: 'eq_fila', esperando: eqFila.length, vagas: EQ_TOTAL });
}

function eqIniciar() {
  const membros = eqFila.splice(0, EQ_TOTAL).filter((s) => s.readyState === 1);
  if (membros.length < EQ_TOTAL) { eqFila.unshift(...membros); return; }
  const seed = Math.floor(Math.random() * 2147483646) + 1;
  const times = membros.map((_, i) => (i < EQ_TOTAL / 2 ? 0 : 1));
  const sala = { membros, times, placar: [0, 0], seed, fim: false };
  membros.forEach((s, i) => {
    s.eqSala = sala;
    s.eqIdx = i;
    enviar(s, { tipo: 'eq_partida', voce: i, time: times[i], times, nomes: membros.map((x) => x.eqNome), seed, meta: EQ_META, visuais: membros.map((x) => x.visual || {}) });
  });
}

function eqMorri(ws, m) {
  const sala = ws.eqSala;
  if (!sala || sala.fim) return;
  const i = ws.eqIdx;
  const por = Number(m.por);
  if (Number.isInteger(por) && por >= 0 && por < EQ_TOTAL && sala.times[por] !== sala.times[i]) {
    sala.placar[sala.times[por]] += 1;
  }
  sala.membros.forEach((s) => enviar(s, { tipo: 'eq_morreu', de: i, por: Number.isInteger(por) ? por : -1 }));
  sala.membros.forEach((s) => enviar(s, { tipo: 'eq_placar', placar: sala.placar }));
  const venc = sala.placar[0] >= EQ_META ? 0 : (sala.placar[1] >= EQ_META ? 1 : null);
  if (venc !== null) {
    sala.fim = true;
    sala.membros.forEach((s) => enviar(s, { tipo: 'eq_fim', vencedor: venc, placar: sala.placar }));
  }
}

// ---------- CS RANK online 4x4: 8 jogadores, 2 equipes, rodadas com compra ----------
const CS_FAST = process.env.CS_FAST === '1';          // só para testes: tempos curtos
const CS_T = (ms) => (CS_FAST ? Math.round(ms / 20) : ms);
const CS_TOTAL = 8;
const CS_RODADAS_VITORIA = 7;
const CS_COMPRA_MS = 15000;
const CS_FIM_RODADA_MS = 4000;
const CS_RODADA_MAX_MS = 120000;
const CS_DINHEIRO_INICIAL = 800;
const CS_PRECOS = { pistola: 200, smg: 1200, rifle: 2700, kit: 400 };
const CS_RECOMPENSA_VITORIA = 3000;
const CS_RECOMPENSA_DERROTA = 1900;
const CS_RECOMPENSA_ABATE = 300;
let csFila = [];

function csEnviarSala(sala, msg) { sala.membros.forEach((s) => enviar(s, msg)); }
function csLimparTimers(sala) { if (sala.timer) { clearTimeout(sala.timer); sala.timer = null; } }
function csAgendar(sala, ms, fn) { csLimparTimers(sala); sala.timer = setTimeout(fn, CS_T(ms)); }

function csSair(ws) {
  csFila = csFila.filter((s) => s !== ws);
  const sala = ws.csSala;
  if (sala) {
    ws.csSala = null;
    sala.membros = sala.membros.filter((s) => s !== ws);
    sala.vivos.delete(ws.csIdx);
    csEnviarSala(sala, { tipo: 'cs_saiu', de: ws.csIdx });
    if (sala.membros.length === 0) csLimparTimers(sala);
  }
}

function csEntrar(ws, m) {
  ws.visual = visualSeguro(m.visual);
  sairFila(ws); sairSala(ws); rankSair(ws); csSair(ws);
  ws.csNome = limpaNome(m.nome || 'Jogador');
  csFila.push(ws);
  if (csFila.length >= CS_TOTAL) {
    csIniciar();
    return;
  }
  enviar(ws, { tipo: 'cs_fila', esperando: csFila.length, vagas: CS_TOTAL });
}

function csIniciar() {
  const membros = csFila.splice(0, CS_TOTAL).filter((s) => s.readyState === 1);
  if (membros.length < CS_TOTAL) { csFila.unshift(...membros); return; }
  const seed = Math.floor(Math.random() * 2147483646) + 1;
  const sala = { membros, times: [], dinheiro: [], vivos: new Set(), placar: [0, 0], rodada: 0, fase: 'parado', timer: null, vencedor: null, prontos: new Set(), seed };
  membros.forEach((s, i) => {
    s.csSala = sala;
    s.csIdx = i;
    sala.times.push(i < CS_TOTAL / 2 ? 0 : 1);
    sala.dinheiro.push(CS_DINHEIRO_INICIAL);
    sala.vivos.add(i);
  });
  membros.forEach((s, i) => enviar(s, { tipo: 'cs_partida', voce: i, time: sala.times[i], times: sala.times, nomes: membros.map((x) => x.csNome), seed, visuais: membros.map((x) => x.visual || {}), dinheiro: CS_DINHEIRO_INICIAL, vitoria_em: CS_RODADAS_VITORIA }));
  // a primeira rodada só começa quando todos carregaram o mapa (cs_pronto), ou depois de 20 s
  csAgendar(sala, 20000, () => { if (sala.rodada === 0) csRodada(sala); });
}

function csPronto(ws) {
  const sala = ws.csSala;
  if (!sala || sala.rodada > 0) return;
  sala.prontos.add(ws.csIdx);
  if (sala.prontos.size === CS_TOTAL) csRodada(sala);
}

function csRodada(sala) {
  sala.rodada += 1;
  sala.fase = 'compra';
  sala.vivos = new Set(sala.times.map((_, i) => i));
  csEnviarSala(sala, { tipo: 'cs_rodada', rodada: sala.rodada, fase: 'compra', duracao: CS_T(CS_COMPRA_MS) / 1000, placar: sala.placar, dinheiro: sala.dinheiro });
  csAgendar(sala, CS_COMPRA_MS, () => {
    sala.fase = 'rodada';
    csEnviarSala(sala, { tipo: 'cs_fase', fase: 'rodada' });
    csAgendar(sala, CS_RODADA_MAX_MS, () => csFimRodada(sala, csMaisVivos(sala), 'tempo'));
  });
}

function csMaisVivos(sala) {
  const vivos = [0, 0];
  sala.vivos.forEach((i) => { vivos[sala.times[i]] += 1; });
  if (vivos[0] === vivos[1]) return null;
  return vivos[0] > vivos[1] ? 0 : 1;
}

function csComprar(ws, m) {
  const sala = ws.csSala;
  if (!sala || sala.fase !== 'compra') return;
  const preco = CS_PRECOS[String(m.item)];
  if (!preco) return;
  const i = ws.csIdx;
  if (sala.dinheiro[i] < preco) {
    enviar(ws, { tipo: 'cs_compra', ok: false, item: m.item, dinheiro: sala.dinheiro[i] });
    return;
  }
  sala.dinheiro[i] -= preco;
  enviar(ws, { tipo: 'cs_compra', ok: true, item: m.item, dinheiro: sala.dinheiro[i] });
}

function csMorri(ws, m) {
  const sala = ws.csSala;
  if (!sala || sala.fase !== 'rodada') return;
  const i = ws.csIdx;
  if (!sala.vivos.has(i)) return;
  sala.vivos.delete(i);
  const por = Number(m.por);
  if (Number.isInteger(por) && por >= 0 && por < CS_TOTAL && sala.vivos.has(por) === true && sala.times[por] !== sala.times[i]) {
    sala.dinheiro[por] += CS_RECOMPENSA_ABATE;
  }
  csEnviarSala(sala, { tipo: 'cs_morreu', de: i, por: Number.isInteger(por) ? por : -1 });
  const timeVivo = [0, 1].find((t) => [...sala.vivos].some((k) => sala.times[k] === t));
  const timeMorto = sala.times[i];
  const algumVivoDoMeuTime = [...sala.vivos].some((k) => sala.times[k] === timeMorto);
  if (!algumVivoDoMeuTime) csFimRodada(sala, 1 - timeMorto, 'eliminacao');
}

function csFimRodada(sala, vencedor, motivo) {
  if (sala.fase !== 'rodada') return;
  csLimparTimers(sala);
  sala.fase = 'fim_rodada';
  if (vencedor === 0 || vencedor === 1) {
    sala.placar[vencedor] += 1;
    sala.times.forEach((t, i) => { sala.dinheiro[i] += t === vencedor ? CS_RECOMPENSA_VITORIA : CS_RECOMPENSA_DERROTA; });
  }
  csEnviarSala(sala, { tipo: 'cs_fim_rodada', vencedor: vencedor === null ? -1 : vencedor, motivo, placar: sala.placar, dinheiro: sala.dinheiro });
  if (vencedor !== null && sala.placar[vencedor] >= CS_RODADAS_VITORIA) {
    sala.fase = 'fim';
    sala.vencedor = vencedor;
    csEnviarSala(sala, { tipo: 'cs_fim', vencedor, placar: sala.placar });
    return;
  }
  csAgendar(sala, CS_FIM_RODADA_MS, () => csRodada(sala));
}

// ---------- rank online: sala de ate 10 jogadores (o resto da sala completa com bots) ----------
// Fluxo: rank_entrar -> rank_fila (esperando) -> rank_partida (seed do mapa, voce, humanos, bots)
// rank_estado: repassa a posicao/estado de cada jogador para os outros da sala
const RANK_MAX = 10;
const RANK_ESPERA_MS = 20000;
const RANK_BOT_LIMITE = 90;
const RANK_BOT_TICK_MS = 100;
const RANK_BOT_HP = 100;
let rankFila = [];
let rankTimer = null;
function rankSair(ws) {
  rankFila = rankFila.filter((s) => s !== ws);
  const sala = ws.rankSala;
  if (sala) {
    ws.rankSala = null;
    sala.membros = sala.membros.filter((s) => s !== ws);
    if (sala.membros.length === 0 && sala.timerBots) { clearInterval(sala.timerBots); sala.timerBots = null; }
    sala.membros.forEach((s) => enviar(s, { tipo: 'rank_saiu', de: ws.rankIdx }));
  }
  if (rankFila.length === 0 && rankTimer) { clearTimeout(rankTimer); rankTimer = null; }
}
function rankIniciar() {
  if (rankTimer) { clearTimeout(rankTimer); rankTimer = null; }
  const membros = rankFila.splice(0, RANK_MAX).filter((s) => s.readyState === 1);
  if (membros.length === 0) return;
  const seed = Math.floor(Math.random() * 2147483646) + 1;
  const sala = { seed, membros, nBots: RANK_MAX - membros.length, bots: [], timerBots: null };
  for (let i = 0; i < sala.nBots; i++) sala.bots.push(rankBotNovo());
  if (sala.nBots > 0) sala.timerBots = setInterval(() => rankBotsTick(sala), RANK_BOT_TICK_MS);
  salas++;
  const jogadores = membros.map((s) => ({ nome: s.rankNome || 'Jogador' }));
  membros.forEach((s, i) => {
    s.rankSala = sala;
    s.rankIdx = i;
    enviar(s, { tipo: 'rank_partida', seed, voce: i, humanos: membros.length, jogadores, bots: RANK_MAX - membros.length, visuais: membros.map((x) => x.visual || {}) });
  });
  // quem ficou na fila depois dos 10 primeiros começa a contar de novo
  if (rankFila.length > 0) rankTimer = setTimeout(rankIniciar, RANK_ESPERA_MS);
}
// ---------- bots do rank: rodam no servidor, todos da sala veem as mesmas posicoes ----------
function rankAleatorio(a, b) { return a + Math.random() * (b - a); }
function rankBotNovo() {
  const x = rankAleatorio(-RANK_BOT_LIMITE, RANK_BOT_LIMITE);
  const z = rankAleatorio(-RANK_BOT_LIMITE, RANK_BOT_LIMITE);
  return { x, z, tx: x, tz: z, vel: rankAleatorio(3, 6), a: 0, t: 0, hp: RANK_BOT_HP, morto: false };
}
function rankBotsTick(sala) {
  const dt = RANK_BOT_TICK_MS / 1000;
  sala.bots.forEach((b) => {
    if (b.morto) return;
    b.t -= dt;
    const dx = b.tx - b.x, dz = b.tz - b.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.5 || b.t <= 0) {
      b.tx = rankAleatorio(-RANK_BOT_LIMITE, RANK_BOT_LIMITE);
      b.tz = rankAleatorio(-RANK_BOT_LIMITE, RANK_BOT_LIMITE);
      b.t = rankAleatorio(6, 12);
    } else {
      const passo = Math.min(d, b.vel * dt);
      b.x += (dx / d) * passo;
      b.z += (dz / d) * passo;
      b.a = Math.atan2(dx, dz);
    }
  });
  const payload = {
    tipo: 'rank_bots',
    b: sala.bots.map((b, i) => ({ i, b })).filter((o) => !o.b.morto).map((o) => ({ i: o.i, x: Math.round(o.b.x * 100) / 100, z: Math.round(o.b.z * 100) / 100, a: Math.round(o.b.a * 100) / 100 })),
  };
  sala.membros.forEach((s) => enviar(s, payload));
}
// tiro de um jogador num bot: o servidor controla a vida e avisa a sala quando o bot morre
function rankAcerta(ws, m) {
  const sala = ws.rankSala;
  if (!sala) return;
  const i = Number(m.id);
  const bot = sala.bots[i];
  if (!bot || bot.morto) return;
  const dano = Math.min(100, Math.max(0, Number(m.dano) || 0));
  bot.hp -= dano;
  if (bot.hp <= 0) {
    bot.morto = true;
    const aviso = { tipo: 'rank_bot_morto', i };
    sala.membros.forEach((s) => enviar(s, aviso));
  }
}
function entrarRank(ws, m) {
  ws.visual = visualSeguro(m.visual);
  sairFila(ws);
  sairSala(ws);
  rankSair(ws);
  ws.rankNome = limpaNome(m.nome || (usuarios[ws.id] && usuarios[ws.id].nome) || 'Jogador');
  rankFila.push(ws);
  if (rankFila.length >= RANK_MAX) { rankIniciar(); return; }
  if (!rankTimer) rankTimer = setTimeout(rankIniciar, RANK_ESPERA_MS);
  enviar(ws, { tipo: 'rank_fila', esperando: rankFila.length, vagas: RANK_MAX });
}
// repassa tiro e parede (com o indice de quem enviou) para os outros da sala
// troca de skin no meio da partida: atualiza o visual guardado e repassa para a sala
function rankVisual(ws, m) {
  ws.visual = visualSeguro(m.visual);
  rankRelay(ws, m);
}
function rankRelay(ws, m) {
  const sala = ws.rankSala || ws.csSala || ws.eqSala;
  if (!sala) return;
  const out = Object.assign({}, m, { de: ws.rankSala ? ws.rankIdx : (ws.csSala ? ws.csIdx : ws.eqIdx) });
  sala.membros.forEach((s) => { if (s !== ws) enviar(s, out); });
}
function rankEstado(ws, m) {
  const sala = ws.rankSala || ws.csSala || ws.eqSala;
  if (!sala) return;
  const out = Object.assign({}, m, { tipo: 'rank_estado', de: ws.rankSala ? ws.rankIdx : (ws.csSala ? ws.csIdx : ws.eqIdx) });
  sala.membros.forEach((s) => { if (s !== ws) enviar(s, out); });
}

// ---------- servidor ----------
const http_server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Mine Block BR online. Jogadores conectados: ' + online.size + '\n');
});
const wss = new WebSocketServer({ server: http_server, maxPayload: 16 * 1024 });

wss.on('connection', (ws) => {
  ws.id = null; ws.grupo = null; ws.oponente = null; ws.vivo = true; ws.cont = 0; ws.janela = Date.now();
  ws.on('pong', () => { ws.vivo = true; });
  ws.on('message', (data) => {
    // limite simples contra flood (jogo manda ~20 msgs/s)
    const agora = Date.now();
    if (agora - ws.janela > 1000) { ws.janela = agora; ws.cont = 0; }
    if (++ws.cont > 120) return;
    let m;
    try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    switch (m.tipo) {
      case 'ping': return enviar(ws, { tipo: 'pong' });
      case 'entrar': return entrar(ws, m);
    }
    if (!ws.id) return;                 // o resto so depois de entrar
    switch (m.tipo) {
      case 'perfil': {
        const u = usuarios[ws.id];
        u.nome = limpaNome(m.nome);
        u.perfil = limpaPerfil(m.perfil);
        salvar();
        if (ws.grupo && grupos.get(ws.grupo)) enviarGrupo(grupos.get(ws.grupo));
        return avisarAmigos(ws.id);
      }
      case 'pedir_amizade': return pedirAmizade(ws, m);
      case 'responder_pedido': return responderPedido(ws, m);
      case 'remover_amigo': return removerAmigo(ws, m);
      case 'convidar': return convidar(ws, m);
      case 'responder_convite': return responderConvite(ws, m);
      case 'sair_grupo': return sairGrupo(ws.id);
      case 'fila': return entrarFila(ws, m);
      case 'sair_fila': return sairFila(ws);
      case 'sair_sala': return sairSala(ws);
      case 'rank_entrar': return entrarRank(ws, m);
      case 'rank_sair': return rankSair(ws);
      case 'rank_estado': return rankEstado(ws, m);
      case 'rank_tiro': case 'rank_muro': case 'rank_morri': case 'rank_emote': return rankRelay(ws, m);
      case 'rank_visual': return rankVisual(ws, m);
      case 'rank_acerta': return rankAcerta(ws, m);
      case 'cs_entrar': return csEntrar(ws, m);
      case 'cs_sair': return csSair(ws);
      case 'cs_comprar': return csComprar(ws, m);
      case 'cs_morri': return csMorri(ws, m);
      case 'cs_pronto': return csPronto(ws);
      case 'eq_entrar': return eqEntrar(ws, m);
      case 'eq_sair': return eqSair(ws);
      case 'eq_morri': return eqMorri(ws, m);
      case 'emote': {
        // repassa o emote para o oponente da sala ou para o resto do grupo
        const eid = String(m.id || '');
        if (!/^[a-z_]{1,20}$/.test(eid)) return;
        const msg = { tipo: 'emote', id: eid, de: ws.id || '' };
        if (ws.oponente) enviar(ws.oponente, msg);
        else if (ws.grupo && grupos.get(ws.grupo)) {
          for (const mid of grupos.get(ws.grupo).membros) if (mid !== ws.id) enviarId(mid, msg);
        }
        return;
      }
      case 'estado': case 'tiro': case 'morri': case 'muro':
        if (ws.oponente) enviar(ws.oponente, m);
        return;
    }
  });
  ws.on('close', () => {
    sairFila(ws);
    sairSala(ws);
    rankSair(ws);
    csSair(ws);
    eqSair(ws);
    if (ws.id && online.get(ws.id) === ws) {
      sairGrupo(ws.id);
      convites.delete(ws.id);
      online.delete(ws.id);
      avisarAmigos(ws.id);
    }
  });
  ws.on('error', () => {});
});

// derruba conexoes mortas e mantem o Render acordado enquanto tem gente jogando
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.vivo) { ws.terminate(); continue; }
    ws.vivo = false;
    try { ws.ping(); } catch (e) {}
  }
}, 25000);

http_server.listen(PORT, () => console.log('Mine Block BR: servidor na porta ' + PORT));
