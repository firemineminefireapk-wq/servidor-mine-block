// Servidor online do Mine Block BR (WebSocket)
const http = require("http");
const { WebSocketServer } = require("ws");

const PORTA = process.env.PORT || 9080; // o Render define PORT sozinho

// o Render precisa de uma resposta HTTP para saber que o servidor está vivo
const servidor = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Mine Block BR online. Jogadores: " + wss.clients.size);
});

const wss = new WebSocketServer({ server: servidor });
let proximoId = 1;

function enviar(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function paraTodos(obj, menos) {
  for (const c of wss.clients) if (c !== menos) enviar(c, obj);
}

function listaJogadores() {
  return [...wss.clients].filter((c) => c.nome).map((c) => ({ id: c.id, nome: c.nome }));
}

wss.on("connection", (ws) => {
  ws.id = proximoId++;
  ws.nome = "";
  ws.vivo = true;
  ws.on("pong", () => (ws.vivo = true));

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (typeof msg !== "object" || msg === null) return;

    if (msg.tipo === "entrar") {
      ws.nome = String(msg.nome || "Jogador").slice(0, 14);
      console.log(ws.nome, "entrou (id " + ws.id + ")");
      enviar(ws, { tipo: "bemvindo", id: ws.id, jogadores: listaJogadores() });
      paraTodos({ tipo: "entrou", id: ws.id, nome: ws.nome }, ws);
    } else if (ws.nome) {
      // qualquer outra mensagem (posição, tiro etc.) é repassada aos outros jogadores
      msg.de = ws.id;
      paraTodos(msg, ws);
    }
  });

  ws.on("close", () => {
    if (ws.nome) {
      console.log(ws.nome, "saiu");
      paraTodos({ tipo: "saiu", id: ws.id });
    }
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
