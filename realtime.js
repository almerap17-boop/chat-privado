let rtChannel = null;
let typingStopTimeout = null;
let remoteTypingMap = new Map();
let isPhotoUploading = false;
let activityCleanupInterval = null;

function setTypingIndicatorText(text) {
  const el = document.getElementById("typing-indicator");
  if (!el) return;
  el.textContent = text || "";
  el.classList.toggle("active", Boolean(text));
}

function getActivePrivatePeerId() {
  if (typeof obtenerDestinatarioPrivadoId === "function") {
    return obtenerDestinatarioPrivadoId();
  }
  return typeof selectedPrivatePeerId !== "undefined" ? selectedPrivatePeerId : "";
}

function getCurrentChatMode() {
  return typeof chatMode !== "undefined" ? chatMode : "group";
}

function renderActivityIndicator() {
  if (!currentUser) {
    setTypingIndicatorText("");
    return;
  }

  const now = Date.now();
  const modeNow = getCurrentChatMode();
  const peerIdNow = getActivePrivatePeerId();

  if (isPhotoUploading && modeNow === "private" && peerIdNow) {
    setTypingIndicatorText("Enviando foto...");
    return;
  }

  const typingNames = [];
  const photoNames = [];

  for (const [uid, info] of remoteTypingMap.entries()) {
    if (!info || uid === currentUser.id) continue;
    if (now - info.ts > 4500) {
      remoteTypingMap.delete(uid);
      continue;
    }

    const scope = info.scope || "group";

    if (modeNow === "group") {
      if (scope === "group" && info.activity === "typing" && info.name) {
        typingNames.push(info.name);
      }
    } else if (modeNow === "private") {
      if (
        scope === "private" &&
        peerIdNow &&
        uid === peerIdNow &&
        info.targetId === currentUser.id &&
        info.name
      ) {
        if (info.activity === "uploading_photo") {
          photoNames.push(info.name);
        } else if (info.activity === "typing") {
          typingNames.push(info.name);
        }
      }
    }
  }

  if (photoNames.length > 0) {
    setTypingIndicatorText(`${photoNames[0]} está enviando foto...`);
    return;
  }

  if (typingNames.length === 0) {
    setTypingIndicatorText("");
  } else if (typingNames.length === 1) {
    setTypingIndicatorText(`${typingNames[0]} está escribiendo...`);
  } else if (typingNames.length === 2) {
    setTypingIndicatorText(`${typingNames[0]} y ${typingNames[1]} están escribiendo...`);
  } else {
    setTypingIndicatorText(`${typingNames.length} personas están escribiendo...`);
  }
}

function emitActivity(activityType, customTargetId = null) {
  if (!rtChannel || !currentUser || !currentProfile) return;
  const fullName = `${currentProfile.nombre} ${currentProfile.primer_apellido}`.trim() || "Alguien";
  const scope = getCurrentChatMode() === "private" ? "private" : "group";
  const targetId = scope === "private" ? (customTargetId || getActivePrivatePeerId() || null) : null;

  rtChannel.send({
    type: "broadcast",
    event: "activity",
    payload: {
      user_id: currentUser.id,
      user_name: fullName,
      scope,
      target_id: targetId,
      activity: activityType
    }
  }).catch(() => {});
}

function notifyTyping() {
  if (!currentUser || !currentProfile) return;
  if (isPhotoUploading) return;

  const input = document.getElementById("msg-input");
  const hasText = Boolean(input && input.value.trim().length > 0);

  if (!hasText) {
    if (typingStopTimeout) {
      clearTimeout(typingStopTimeout);
      typingStopTimeout = null;
    }
    emitActivity(null);
    return;
  }

  emitActivity("typing");
  if (typingStopTimeout) clearTimeout(typingStopTimeout);
  typingStopTimeout = setTimeout(() => {
    typingStopTimeout = null;
    if (!isPhotoUploading) {
      emitActivity(null);
    }
  }, 1800);
}

function notifyPhotoUploading(uploading, targetPeerId = null) {
  if (getCurrentChatMode() !== "private" && uploading) return;

  isPhotoUploading = Boolean(uploading);
  if (typingStopTimeout) {
    clearTimeout(typingStopTimeout);
    typingStopTimeout = null;
  }

  const peerId = targetPeerId || getActivePrivatePeerId() || null;
  if (isPhotoUploading) {
    emitActivity("uploading_photo", peerId);
  } else {
    emitActivity(null, peerId);
  }
  renderActivityIndicator();
}

function broadcastSofiCallState(inCall, targetUserId = "") {
  if (!rtChannel || !currentUser || currentProfile?.rol !== "admin") return;
  rtChannel.send({
    type: "broadcast",
    event: "sofi_call_state",
    payload: {
      inCall: Boolean(inCall),
      target_user_id: targetUserId ? String(targetUserId) : ""
    }
  }).catch(() => {});
}

function broadcastPrivateCallInvite(targetUserId, roomId, action = "ringing", remainingSec = 10, extra = {}) {
  if (!rtChannel || !currentUser || currentProfile?.rol !== "admin" || !targetUserId) return;
  rtChannel.send({
    type: "broadcast",
    event: "private_call_invite",
    payload: {
      from_user_id: String(currentUser.id),
      from_name: `${currentProfile.nombre} ${currentProfile.primer_apellido}`.trim() || "Sofi",
      target_user_id: String(targetUserId),
      room_id: String(roomId || ""),
      action,
      remaining_sec: Number(remainingSec) || 10,
      ...(extra && typeof extra === "object" ? extra : {})
    }
  }).catch(() => {});
}

async function broadcastNewMessage(msgData, isPrivate = false) {
  if (!rtChannel || !msgData?.id) return;
  const eventName = isPrivate ? "new_private_message" : "new_message";
  await rtChannel.send({
    type: "broadcast",
    event: eventName,
    payload: msgData
  }).catch(() => {});
}

async function manejarMensajePrivadoEntrante(msg) {
  if (!msg || !currentUser) return;
  const participa =
    String(msg.remitente_id) === String(currentUser.id) ||
    String(msg.destinatario_id) === String(currentUser.id);
  if (!participa) return;

  remoteTypingMap.delete(msg.remitente_id);
  renderActivityIndicator();

  if (getCurrentChatMode() === "private" && typeof coincideConversacionPrivada === "function") {
    if (coincideConversacionPrivada(msg) && typeof renderMensajePrivado === "function") {
      renderMensajePrivado(msg);
    }
  }
}

async function desconectarTiempoReal() {
  if (typingStopTimeout) {
    clearTimeout(typingStopTimeout);
    typingStopTimeout = null;
  }
  if (activityCleanupInterval) {
    clearInterval(activityCleanupInterval);
    activityCleanupInterval = null;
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

let lastInvitePayload = null;

function reprocesarInvitacionPendiente() {
  if (!lastInvitePayload || typeof currentUser === "undefined" || !currentUser?.id) return;
  if (String(lastInvitePayload.target_user_id) === String(currentUser.id)) {
    if (typeof manejarInvitacionLlamadaPrivada === "function") {
      manejarInvitacionLlamadaPrivada(lastInvitePayload);
    }
  }
}

async function suscribirTiempoReal() {
  await desconectarTiempoReal();
  if (!currentUser || typeof sb === "undefined") return;

  const ch = sb.channel("sala-privada-realtime", {
    config: { broadcast: { ack: false } }
  });
  rtChannel = ch;

  rtChannel
    .on("broadcast", { event: "new_message" }, async ({ payload }) => {
      if (!payload?.id || payload.destinatario_id) return;
      remoteTypingMap.delete(payload.autor_id);
      renderActivityIndicator();

      if (!payload.perfiles && payload.autor_id) {
        const { data: prof } = await sb
          .from("perfiles")
          .select("nombre, primer_apellido, pais, ciudad")
          .eq("id", payload.autor_id)
          .single();
        if (prof) payload.perfiles = prof;
      }
      if (getCurrentChatMode() === "group") {
        if (typeof renderMensaje === "function") renderMensaje(payload);
      }
    })
    .on("broadcast", { event: "new_private_message" }, async ({ payload }) => {
      await manejarMensajePrivadoEntrante(payload);
    })
    .on("broadcast", { event: "activity" }, ({ payload }) => {
      if (!payload?.user_id || payload.user_id === currentUser.id) return;

      if (!payload.activity) {
        remoteTypingMap.delete(payload.user_id);
      } else {
        remoteTypingMap.set(payload.user_id, {
          name: payload.user_name || "Alguien",
          scope: payload.scope || "group",
          targetId: payload.target_id || null,
          activity: payload.activity,
          ts: Date.now()
        });
      }
      renderActivityIndicator();
    })
    .on("broadcast", { event: "sofi_call_state" }, ({ payload }) => {
      if (typeof sofiEnLlamada !== "undefined") {
        sofiEnLlamada = Boolean(payload?.inCall);
      }
      if (typeof sofiCallTargetId !== "undefined") {
        sofiCallTargetId = payload?.target_user_id ? String(payload.target_user_id) : "";
      }
      if (typeof actualizarAvisoSofiEnLlamada === "function") {
        actualizarAvisoSofiEnLlamada();
      }
    })
    .on("broadcast", { event: "private_call_invite" }, ({ payload }) => {
      if (!payload) return;
      lastInvitePayload = payload;
      if (typeof currentUser === "undefined" || !currentUser?.id) return;
      if (String(payload.target_user_id) !== String(currentUser.id)) return;
      if (typeof manejarInvitacionLlamadaPrivada === "function") {
        manejarInvitacionLlamadaPrivada(payload);
      }
    })
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "mensajes" },
      async (payload) => {
        const row = payload?.new;
        if (!row?.id) return;
        remoteTypingMap.delete(row.autor_id);
        renderActivityIndicator();

        if (document.getElementById("msg-" + row.id)) return;
        const { data: fullMsg } = await sb
          .from("mensajes")
          .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
          .eq("id", row.id)
          .single();
        if (fullMsg && getCurrentChatMode() === "group" && typeof renderMensaje === "function") {
          renderMensaje(fullMsg);
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "mensajes_privados" },
      async (payload) => {
        await manejarMensajePrivadoEntrante(payload?.new);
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
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "historial_llamadas" },
      async (payload) => {
        const row = payload?.new || payload?.old;
        if (!row || !currentUser) return;
        const involucrado =
          String(row.user_id) === String(currentUser.id) ||
          String(row.admin_id) === String(currentUser.id) ||
          currentProfile?.rol === "admin";
        if (!involucrado) return;
        if (
          payload.eventType === "INSERT" &&
          row.estado === "timbrando" &&
          String(row.user_id) === String(currentUser.id) &&
          typeof manejarInvitacionLlamadaPrivada === "function"
        ) {
          manejarInvitacionLlamadaPrivada({
            from_user_id: String(row.admin_id || ""),
            from_name: "Sofi",
            target_user_id: String(row.user_id),
            room_id: String(row.room_id || ""),
            action: "ringing",
            remaining_sec: Number(row.duracion_objetivo_seg) || 10,
            call_id: String(row.id),
            call_type: row.tipo_llamada || "previa_10s",
            duration_sec: Number(row.duracion_objetivo_seg) || 10
          });
        }
        if (typeof sincronizarHistorialLlamadas === "function") {
          await sincronizarHistorialLlamadas();
        }
        if (typeof actualizarUIEmision === "function") {
          actualizarUIEmision();
        }
        const histModal = document.getElementById("call-history-modal");
        if (histModal && !histModal.classList.contains("hidden") && typeof abrirHistorialLlamadas === "function") {
          await abrirHistorialLlamadas();
        }
      }
    )
    .subscribe();

  activityCleanupInterval = setInterval(() => {
    if (remoteTypingMap.size > 0) {
      renderActivityIndicator();
    }
  }, 1500);
}
