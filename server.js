// Servidor online do Mine Block BR (WebSocket)
// - "entrar": identifica o jogador
// - "fila": entra na fila do Gladiadores x1; quando há 2 pessoas, cria uma sala e avisa os dois
// - dentro da sala, "estado", "tiro" e "morri" são repassados só para o oponente
const http = require("http");
const { WebSocketServer } = require("ws");

const PORTA = process.env.PORT || 9080; // o Render define PORT sozinho

const servidor = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(
    "Mine Block BR online. Jogadores: " + wss.clients.size +
      " | Na fila: " + fila.length + " | Salas: " + salas.size
  );
});

const wss = new WebSocketServer({ server: servidor });
let proximoId = 1;
let proximaSala = 1;
let fila = []; // jogadores esperando oponente
const salas = new Map(); // id -> [wsA, wsB]

function enviar(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function sairDaFila(ws) {
  fila = fila.filter((c) => c !== ws);
}

function sairDaSala(ws, avisar) {
  if (!ws.sala) return;
  const par = salas.get(ws.sala);
  if (par) {
    const outro = par.find((c) => c !== ws);
    if (outro) {
      outro.sala = null;
      if (avisar) enviar(outro, { tipo: "oponente_saiu" });
    }
    salas.delete(ws.sala);
  }
  ws.sala = null;
}

function tentarParear() {
  fila = fila.filter((c) => c.readyState === 1);
  while (fila.length >= 2) {
    const a = fila.shift();
    const b = fila.shift();
    const id = proximaSala++;
    a.sala = b.sala = id;
    salas.set(id, [a, b]);
    console.log("Sala " + id + ": " + a.nome + " x " + b.nome);
    enviar(a, { tipo: "partida", sala: id, voce: 0, oponente: { id: b.id, nome: b.nome } });
    enviar(b, { tipo: "partida", sala: id, voce: 1, oponente: { id: a.id, nome: a.nome } });
  }
}

wss.on("connection", (ws) => {
  ws.id = proximoId++;
  ws.nome = "";
  ws.sala = null;
  ws.vivo = true;
  ws.on("pong", () => (ws.vivo = true));

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (typeof msg !== "object" || msg === null) return;

    switch (msg.tipo) {
      case "entrar":
        ws.nome = String(msg.nome || "Jogador").slice(0, 14);
        console.log(ws.nome + " entrou (id " + ws.id + ")");
        enviar(ws, { tipo: "bemvindo", id: ws.id });
        break;
      case "fila":
        if (msg.nome) ws.nome = String(msg.nome).slice(0, 14);
        if (!ws.nome) ws.nome = "Jogador";
        if (ws.sala) sairDaSala(ws, true);
        sairDaFila(ws);
        fila.push(ws);
        tentarParear();
        break;
      case "sair_fila":
        sairDaFila(ws);
        break;
      case "sair_sala":
        sairDaSala(ws, true);
        break;
      case "estado":
      case "tiro":
      case "morri": {
        const par = ws.sala && salas.get(ws.sala);
        if (par) enviar(par.find((c) => c !== ws), msg);
        break;
      }
    }
  });

  ws.on("close", () => {
    sairDaFila(ws);
    sairDaSala(ws, true);
    if (ws.nome) console.log(ws.nome + " saiu");
  });
});

// derruba conexões mortas a cada 30s
setInterval(() => {
  for (const c of wss.clients) {
    if (!c.vivo) { c.terminate(); continue; }
    c.vivo = false;
    c.ping();
  }
}, 30000);

servidor.listen(PORTA, () => console.log("Servidor na porta " + PORTA));
