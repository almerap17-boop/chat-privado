let chatChannel = null;
let typingStopTimeout = null;
let lastActivitySent = "";
const activeActivities = new Map();

function renderActivityIndicator() {
  const el = document.getElementById("typing-indicator");
  if (!el) return;

  const items = Array.from(activeActivities.values());
  if (!items.length) {
    el.textContent = "";
    return;
  }

  const writing = items.filter(x => x.type === "writing").map(x => x.name);
  const uploading = items.filter(x => x.type === "photo").map(x => x.name);

  const parts = [];
  if (uploading.length) {
    parts.push(`${uploading.join(", ")} ${uploading.length > 1 ? "están enviando foto..." : "está enviando foto..."}`);
  }
  if (writing.length) {
    parts.push(`${writing.join(", ")} ${writing.length > 1 ? "están escribiendo..." : "está escribiendo..."}`);
  }

  el.textContent = parts.join(" • ");
}

function setRemoteActivity(userId, name, type) {
  if (!userId || userId === currentUser?.id) return;
  if (!type) {
    activeActivities.delete(userId);
  } else {
    activeActivities.set(userId, { name: name || "Alguien", type, updatedAt: Date.now() });
  }
  renderActivityIndicator();
}

async function emitActivity(type) {
  if (!chatChannel || !currentUser || !currentProfile) return;
  const signature = `${type}:${currentUser.id}`;
  if (type && lastActivitySent === signature) return;
  lastActivitySent = type ? signature : "";

  try {
    await chatChannel.send({
      type: "broadcast",
      event: "activity",
      payload: {
        userId: currentUser.id,
        name: `${currentProfile.nombre} ${currentProfile.primer_apellido}`.trim(),
        type: type || null
      }
    });
  } catch (e) {}
}

function notifyTyping() {
  if (!currentUser) return;
  emitActivity("writing");
  if (typingStopTimeout) clearTimeout(typingStopTimeout);
  typingStopTimeout = setTimeout(() => {
    emitActivity(null);
  }, 1500);
}

function notifyPhotoUploading(isUploading) {
  if (!currentUser) return;
  emitActivity(isUploading ? "photo" : null);
}

async function broadcastNewMessage(msgObj) {
  if (!chatChannel || !msgObj) return;
  try {
    await chatChannel.send({
      type: "broadcast",
      event: "new_message",
      payload: msgObj
    });
  } catch (e) {}
}

async function suscribirTiempoReal() {
  if (chatChannel) {
    await sb.removeChannel(chatChannel);
    chatChannel = null;
  }
  activeActivities.clear();
  renderActivityIndicator();

  chatChannel = sb.channel("sala-chat-general", {
    config: { broadcast: { ack: false } }
  })
    .on("broadcast", { event: "new_message" }, (payload) => {
      if (payload?.payload) {
        renderMensaje(payload.payload);
      }
    })
    .on("broadcast", { event: "activity" }, (payload) => {
      const data = payload?.payload;
      if (!data?.userId) return;
      setRemoteActivity(data.userId, data.name, data.type);
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "mensajes" }, async (payload) => {
      const { data } = await sb
        .from("mensajes")
        .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
        .eq("id", payload.new.id)
        .single();
      if (data) renderMensaje(data);
    })
    .on("postgres_changes", { event: "DELETE", schema: "public", table: "mensajes" }, (payload) => {
      const el = document.getElementById("msg-" + payload.old.id);
      if (el) el.remove();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "app_config" }, (payload) => {
      appConfig = payload.new;
      actualizarUIEmision();
      if (!appConfig.video_activa) finalizarVideo();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "perfiles" }, async (payload) => {
      if (currentUser && payload.new.id === currentUser.id && payload.new.bloqueado) {
        alert("Has sido bloqueado por el administrador.");
        await sb.auth.signOut();
      }
    })
    .subscribe();
}

async function desconectarTiempoReal() {
  if (typingStopTimeout) {
    clearTimeout(typingStopTimeout);
    typingStopTimeout = null;
  }
  lastActivitySent = "";
  activeActivities.clear();
  renderActivityIndicator();
  if (chatChannel) {
    await sb.removeChannel(chatChannel);
    chatChannel = null;
  }
}
