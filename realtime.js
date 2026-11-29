let rtChannel = null;
let typingStopTimeout = null;
let remoteTypingMap = new Map();
let isPhotoUploading = false;

function setTypingIndicatorText(text) {
  const el = document.getElementById("typing-indicator");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("active", Boolean(text));
}

function renderActivityIndicator() {
  if (isPhotoUploading) {
    setTypingIndicatorText("Enviando foto...");
    return;
  }
  const now = Date.now();
  const activeNames = [];
  for (const [uid, info] of remoteTypingMap.entries()) {
    if (uid === currentUser?.id) continue;
    if (now - info.ts > 4500) {
      remoteTypingMap.delete(uid);
    } else if (info.name) {
      activeNames.push(info.name);
    }
  }
  if (activeNames.length === 0) {
    setTypingIndicatorText("");
  } else if (activeNames.length === 1) {
    setTypingIndicatorText(`${activeNames[0]} está escribiendo...`);
  } else if (activeNames.length === 2) {
    setTypingIndicatorText(`${activeNames[0]} y ${activeNames[1]} están escribiendo...`);
  } else {
    setTypingIndicatorText(`${activeNames.length} personas están escribiendo...`);
  }
}

function emitActivity(activityType) {
  if (!rtChannel || !currentUser || !currentProfile) return;
  const fullName = `${currentProfile.nombre} ${currentProfile.primer_apellido}`.trim();
  rtChannel.send({
    type: "broadcast",
    event: "activity",
    payload: {
      user_id: currentUser.id,
      user_name: fullName,
      activity: activityType
    }
  }).catch(() => {});
}

function notifyTyping() {
  if (!currentUser || !currentProfile) return;
  emitActivity("typing");
  if (typingStopTimeout) clearTimeout(typingStopTimeout);
  typingStopTimeout = setTimeout(() => {
    emitActivity(null);
  }, 1800);
}

function notifyPhotoUploading(uploading) {
  isPhotoUploading = Boolean(uploading);
  if (isPhotoUploading) {
    emitActivity("uploading_photo");
    renderActivityIndicator();
  } else {
    emitActivity(null);
    renderActivityIndicator();
  }
}

async function broadcastNewMessage(msgData, isPrivate = false) {
  if (!rtChannel || !msgData?.id) return;
  await rtChannel.send({
    type: "broadcast",
    event: isPrivate ? "new_private_message" : "new_message",
    payload: msgData
  }).catch(() => {});
}

async function desconectarTiempoReal() {
  if (typingStopTimeout) {
    clearTimeout(typingStopTimeout);
    typingStopTimeout = null;
  }
  remoteTypingMap.clear();
  isPhotoUploading = false;
  setTypingIndicatorText("");

  if (rtChannel && typeof sb !== "undefined") {
    try {
      await sb.removeChannel(rtChannel);
    } catch (e) {}
    rtChannel = null;
  }
}

async function suscribirTiempoReal() {
  await desconectarTiempoReal();
  if (!currentUser || typeof sb === "undefined") return;

  rtChannel = sb.channel("sala-privada-realtime", {
    config: { broadcast: { ack: false } }
  });

  rtChannel
    .on("broadcast", { event: "new_message" }, async ({ payload }) => {
      if (!payload?.id) return;
      if (!payload.perfiles && payload.autor_id) {
        const { data: prof } = await sb
          .from("perfiles")
          .select("nombre, primer_apellido, pais, ciudad")
          .eq("id", payload.autor_id)
          .single();
        if (prof) payload.perfiles = prof;
      }
      if (typeof chatMode === "undefined" || chatMode === "group") {
        if (typeof renderMensaje === "function") renderMensaje(payload);
      }
    })
    .on("broadcast", { event: "new_private_message" }, async ({ payload }) => {
      if (!payload?.id) return;
      const participa =
        payload.remitente_id === currentUser.id ||
        payload.destinatario_id === currentUser.id ||
        currentProfile?.rol === "admin";
      if (!participa) return;

      if (typeof chatMode !== "undefined" && chatMode === "private" && typeof coincideConversacionPrivada === "function") {
        if (coincideConversacionPrivada(payload)) {
          if (typeof renderMensajePrivado === "function") renderMensajePrivado(payload);
        }
      }
    })
    .on("broadcast", { event: "activity" }, ({ payload }) => {
      if (!payload?.user_id || payload.user_id === currentUser.id) return;
      if (payload.activity === "typing") {
        remoteTypingMap.set(payload.user_id, {
          name: payload.user_name || "Alguien",
          ts: Date.now()
        });
      } else {
        remoteTypingMap.delete(payload.user_id);
      }
      renderActivityIndicator();
    })
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "mensajes" },
      async (payload) => {
        const row = payload?.new;
        if (!row?.id || document.getElementById("msg-" + row.id)) return;
        const { data: fullMsg } = await sb
          .from("mensajes")
          .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
          .eq("id", row.id)
          .single();
        if (fullMsg && (typeof chatMode === "undefined" || chatMode === "group") && typeof renderMensaje === "function") {
          renderMensaje(fullMsg);
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "mensajes_privados" },
      async (payload) => {
        const row = payload?.new;
        if (!row?.id || document.getElementById("pmsg-" + row.id)) return;
        if (typeof chatMode !== "undefined" && chatMode === "private" && typeof coincideConversacionPrivada === "function") {
          if (coincideConversacionPrivada(row) && typeof renderMensajePrivado === "function") {
            renderMensajePrivado(row);
          }
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "DELETE", schema: "public", table: "mensajes" },
      (payload) => {
        const oldId = payload?.old?.id;
        if (oldId) {
          const el = document.getElementById("msg-" + oldId);
          if (el) el.remove();
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "app_config", filter: "id=eq.1" },
      (payload) => {
        if (payload?.new && typeof appConfig !== "undefined") {
          appConfig = { ...appConfig, ...payload.new };
          if (typeof actualizarUIEmision === "function") actualizarUIEmision();
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "perfiles" },
      async (payload) => {
        const updated = payload?.new;
        if (!updated?.id || !currentUser) return;
        if (updated.id === currentUser.id && updated.bloqueado) {
          alert("Tu cuenta ha sido suspendida por el administrador.");
          if (typeof cerrarSesion === "function") await cerrarSesion();
        }
      }
    )
    .subscribe();

  setInterval(() => {
    if (remoteTypingMap.size > 0) {
      renderActivityIndicator();
    }
  }, 1500);
}
