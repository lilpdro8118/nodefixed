// ✅ Backend unificado en CommonJS: usuarios + conexiones + filtro IP con firebaseKey personalizado

const express = require("express");
const admin = require("firebase-admin");
const cors = require("cors");
const fetch = require("node-fetch");

const { initializeApp, getApps, getApp } = admin;
const getFirestore = admin.firestore;

const app = express();
const port = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

// 🔐 Firebase principal
const firebaseKey = process.env.FIREBASE_KEY;
if (!firebaseKey) {
  console.error("❌ ERROR: Falta la variable FIREBASE_KEY");
  process.exit(1);
}
const mainServiceAccount = JSON.parse(firebaseKey);
admin.initializeApp({ credential: admin.credential.cert(mainServiceAccount) });
const db = getFirestore();

// 📡 SSE: Lista de conexiones activas
const clients = [];

// 🌐 Estructuras del filtro IP
const ipToBotMap = {}; // { ip: { botToken, chatId, firebaseKey } }
const allIps = {};
const pendingCaptures = [];

// 🧠 Obtener IP real
function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) return forwarded.split(",")[0].trim();
  const remoteAddress =
    req.socket?.remoteAddress || req.connection?.remoteAddress;
  return remoteAddress?.startsWith("::ffff:")
    ? remoteAddress.substring(7)
    : remoteAddress;
}

// 📥 POST /set-capture: asigna nueva captura de IP con validación Firebase
app.post("/set-capture", async (req, res) => {
  const { botToken, chatId, firebaseKey } = req.body;
  if (!botToken || !chatId || !firebaseKey) {
    return res.status(400).json({ error: "Faltan parámetros" });
  }

  try {
    const firebaseConfig = JSON.parse(firebaseKey);
    const testAppName = `validate-${Date.now()}`;

    // Inicializa app temporal para validación
    const testApp = admin.initializeApp(
      { credential: admin.credential.cert(firebaseConfig) },
      testAppName
    );
    const testDb = admin.firestore(testApp);

    // Prueba simple de acceso
    await testDb.listCollections();

    // Si pasó, se guarda la captura
    pendingCaptures.push({ botToken, chatId, firebaseKey });
    res.json({
      message: "✅ Captura agregada y Firebase validado correctamente.",
      pending: pendingCaptures.length,
    });
  } catch (err) {
    console.error("❌ Error validando firebaseKey:", err.message);
    res
      .status(400)
      .json({ error: "Credencial Firebase inválida o no accesible." });
  }
});

// 📥 POST /usuarios: lógica principal
app.post("/usuarios", async (req, res) => {
  const { userId, data } = req.body;
  if (!userId || !data)
    return res.status(400).json({ error: "Faltan parámetros" });

  const ip = getClientIp(req);
  allIps[ip] = (allIps[ip] || 0) + 1;

  // Captura si es nueva IP
  if (!ipToBotMap[ip] && allIps[ip] === 1 && pendingCaptures.length > 0) {
    const config = pendingCaptures.shift();
    ipToBotMap[ip] = config;
    console.log(`🎯 IP ${ip} asociada a captura con chatId ${config.chatId}`);
  }

  const config = ipToBotMap[ip];
  if (config) {
    try {
      const { firebaseKey } = config;
      const firebaseConfig = JSON.parse(firebaseKey);
      const appName = `filtered-${ip}`;

      if (!getApps().some((app) => app.name === appName)) {
        admin.initializeApp(
          { credential: admin.credential.cert(firebaseConfig) },
          appName
        );
      }

      const customDb = admin.firestore(getApp(appName));
      await customDb
        .collection("usuarios_filtrados")
        .doc(userId)
        .set(data, { merge: true });
      console.log(
        `✅ userId ${userId} guardado en Firestore personalizada para IP ${ip}`
      );
    } catch (err) {
      console.error(
        "❌ Error guardando en Firestore personalizada:",
        err.message
      );
    }
  } else {
    await db.collection("usuarios").doc(userId).set(data, { merge: true });
  }

  res.status(200).json({ success: true, ip, redirigido: !!config });
});

// SSE conexiones
app.get("/events/:userId", (req, res) => {
  const userId = req.params.userId;
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const hora = new Date().toLocaleTimeString();
  const client = { userId, res };
  clients.push(client);

  req.on("close", () => {
    clients.splice(clients.indexOf(client), 1);
    console.log(`❌ Cliente desconectado: ${userId} a las ${hora}`);
  });

  console.log(`🟢 Cliente conectado: ${userId} a las ${hora}`);
});

app.listen(port, () => {
  console.log(`🚀 Backend unificado corriendo en http://localhost:${port}`);
});
