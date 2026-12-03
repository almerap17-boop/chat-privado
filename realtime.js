let rtChannel = null;
let typingStopTimeout = null;
let remoteTypingMap = new Map();
let isPhotoUploading = false;
let activityCleanupInterval = null;
let onlineUsersSet = new Set();
let seenPrivateMsgIds = new Set();

function setConnectionStatusPill(isOnline, customLabel = null) {
  const pill = document.getElementById("live-connection-pill");
  const label = document.getElementById("live-connection-label");
  if (!pill || !label) return;
  pill.classList.toggle("conn-online", Boolean(isOnline));
  pill.classList.toggle("conn-offline", !isOnline);
  if (customLabel) {
    label.textContent = customLabel;
  } else {
    label.textContent = isOnline ? "Conectado" : "Desconectado";
  }
}

function isUserOnline(userId) {
  if (!userId) return false;
  return onlineUsersSet.has(String(userId));
}

function setTypingIndicatorHtml(htmlContent) {
  const el = document.getElementById("typing-indicator");
  const contentEl = document.getElementById("typing-indicator-content");
  if (!el) return;
  const hasContent = Boolean(htmlContent && htmlContent.trim().length > 0);
  if (contentEl) {
    contentEl.innerHTML = htmlContent || "";
  } else {
    el.innerHTML = htmlContent || "";
  }
  el.classList.toggle("active", hasContent);
}

function buildTypingBubbleHtml(labelText, isSofi = false) {
  const safe = typeof escapeHtml === "function" ? escapeHtml(labelText) : labelText;
  return `
    <span class="typing-pill ${isSofi ? "typing-sofi" : "typing-peer"}">
      <span class="typing-dots"><span></span><span></span><span></span></span>
      <span>${safe}</span>
    </span>
  `;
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
    setTypingIndicatorHtml("");
    return;
  }

  const now = Date.now();
  const modeNow = getCurrentChatMode();
  const peerIdNow = String(getActivePrivatePeerId() || "");
  const isAdminNow = typeof currentProfile !== "undefined" && currentProfile?.rol === "admin";

  if (isPhotoUploading && modeNow === "private" && peerIdNow) {
    setTypingIndicatorHtml(buildTypingBubbleHtml("Enviando foto...", isAdminNow));
    return;
  }

  const typingEntries = [];
  const photoEntries = [];

  for (const [uid, info] of remoteTypingMap.entries()) {
    if (!info || String(uid) === String(currentUser.id)) continue;
    if (now - info.ts > 4500) {
      remoteTypingMap.delete(uid);
      continue;
    }

    const scope = info.scope || "group";
    const isSenderSofi = typeof sofiAdminProfile !== "undefined" && sofiAdminProfile?.id && String(uid) === String(sofiAdminProfile.id);

    if (modeNow === "group") {
      if (scope === "group" && info.activity === "typing" && info.name) {
        typingEntries.push({ name: info.name, isSofi: isSenderSofi });
      }
    } else if (modeNow === "private") {
      if (
        scope === "private" &&
        peerIdNow &&
        String(uid) === peerIdNow &&
        String(info.targetId) === String(currentUser.id) &&
        info.name
      ) {
        if (info.activity === "uploading_photo") {
          photoEntries.push({ name: info.name, isSofi: isSenderSofi });
        } else if (info.activity === "typing") {
          typingEntries.push({ name: info.name, isSofi: isSenderSofi });
        }
      }
    }
  }

  if (photoEntries.length > 0) {
    const first = photoEntries[0];
    setTypingIndicatorHtml(buildTypingBubbleHtml(`${first.name} está enviando foto...`, first.isSofi));
    return;
  }

  if (typingEntries.length === 0) {
    setTypingIndicatorHtml("");
  } else if (typingEntries.length === 1) {
    const one = typingEntries[0];
    const displayLabel = !isAdminNow && one.isSofi ? "Sofi está escribiendo..." : `${one.name} está escribiendo...`;
    setTypingIndicatorHtml(buildTypingBubbleHtml(displayLabel, one.isSofi));
  } else if (typingEntries.length === 2) {
    setTypingIndicatorHtml(buildTypingBubbleHtml(`${typingEntries[0].name} y ${typingEntries[1].name} están escribiendo...`, false));
  } else {
    setTypingIndicatorHtml(buildTypingBubbleHtml(`${typingEntries.length} personas están escribiendo...`, false));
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

  const esParaMi = String(msg.destinatario_id) === String(currentUser.id);
  const peerActivo = String(getActivePrivatePeerId() || "");
  const viendoEstaConversacion =
    getCurrentChatMode() === "private" &&
    typeof coincideConversacionPrivada === "function" &&
    coincideConversacionPrivada(msg) &&
    document.visibilityState === "visible";

  if (msg.id) {
    const dedupKey = `pmsg_${msg.id}`;
    if (!seenPrivateMsgIds.has(dedupKey)) {
      seenPrivateMsgIds.add(dedupKey);
      if (seenPrivateMsgIds.size > 400) {
        const firstKey = seenPrivateMsgIds.values().next().value;
        seenPrivateMsgIds.delete(firstKey);
      }

      if (esParaMi && !viendoEstaConversacion) {
        const remKey = String(msg.remitente_id);
        if (typeof unreadPrivateBySender !== "undefined") {
          unreadPrivateBySender[remKey] = (Number(unreadPrivateBySender[remKey]) || 0) + 1;
        }
        if (typeof actualizarBadgesNoLeidos === "function") {
          actualizarBadgesNoLeidos();
        }

        let nombreRem = "Un usuario";
        if (typeof perfilesPorId !== "undefined" && perfilesPorId[remKey]) {
          nombreRem = `${perfilesPorId[remKey].nombre || ""} ${perfilesPorId[remKey].primer_apellido || ""}`.trim() || nombreRem;
        } else if (typeof sb !== "undefined") {
          try {
            const { data: prof } = await sb
              .from("perfiles")
              .select("id, nombre, primer_apellido")
              .eq("id", msg.remitente_id)
              .single();
            if (prof) {
              if (typeof perfilesPorId !== "undefined") perfilesPorId[remKey] = prof;
              nombreRem = `${prof.nombre || ""} ${prof.primer_apellido || ""}`.trim() || nombreRem;
            }
          } catch (e) {}
        }

        const vistaPrevia = msg.vista_unica
          ? "🔥 Envió una foto privada de vista única (1x)"
          : (msg.contenido || "Te envió un mensaje privado");

        if (typeof mostrarNotificacionFlotante === "function") {
          mostrarNotificacionFlotante({
            senderId: remKey,
            senderName: nombreRem,
            previewText: vistaPrevia,
            isPrivate: true
          });
        }
      }
    }
  }

  if (getCurrentChatMode() === "private" && typeof coincideConversacionPrivada === "function") {
    if (coincideConversacionPrivada(msg) && typeof renderMensajePrivado === "function") {
      renderMensajePrivado(msg);
      if (esParaMi && String(msg.remitente_id) === peerActivo && typeof limpiarNoLeidosDePeer === "function") {
        limpiarNoLeidosDePeer(peerActivo);
      }
    }
  }
}

function syncPresenceFromChannel(ch) {
  if (!ch || typeof ch.presenceState !== "function") return;
  const state = ch.presenceState();
  const nextOnline = new Set();

  Object.values(state || {}).forEach((presences) => {
    if (!Array.isArray(presences)) return;
    presences.forEach((p) => {
      if (p?.user_id) {
        nextOnline.add(String(p.user_id));
      }
    });
  });

  if (currentUser?.id) {
    nextOnline.add(String(currentUser.id));
  }

  onlineUsersSet = nextOnline;

  if (typeof actualizarChipPresenciaPeer === "function") {
    actualizarChipPresenciaPeer();
  }
  if (typeof refrescarOpcionesSelectorMiembros === "function") {
    refrescarOpcionesSelectorMiembros();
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
  onlineUsersSet.clear();
  isPhotoUploading = false;
  setTypingIndicatorHtml("");
  if (typeof setConnectionStatusPill === "function") {
    setConnectionStatusPill(false, "Desconectado");
  }

  if (rtChannel && typeof sb !== "undefined") {
    try {
      const nombreActual = `${currentProfile?.nombre || ""} ${currentProfile?.primer_apellido || ""}`.trim() || "Miembro";
      await rtChannel.send({
        type: "broadcast",
        event: "presence_event",
        payload: {
          user_id: String(currentUser?.id || ""),
          user_name: nombreActual,
          status: "offline",
          ts: Date.now()
        }
      });
    } catch (e) {}
    try {
      await rtChannel.untrack();
    } catch (e) {}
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
  if (rtChannel && typeof sb !== "undefined") {
    const oldCh = rtChannel;
    rtChannel = null;
    oldCh.untrack().catch(() => {});
    sb.removeChannel(oldCh).catch(() => {});
  }
  if (typingStopTimeout) { clearTimeout(typingStopTimeout); typingStopTimeout = null; }
  if (activityCleanupInterval) { clearInterval(activityCleanupInterval); activityCleanupInterval = null; }
  remoteTypingMap.clear();
  isPhotoUploading = false;
  setTypingIndicatorHtml("");
  if (!currentUser || typeof sb === "undefined") return;

  if (typeof setConnectionStatusPill === "function") {
    setConnectionStatusPill(false, "Conectando...");
  }

  const ch = sb.channel("sala-privada-realtime", {
    config: {
      broadcast: { ack: false },
      presence: { key: String(currentUser.id) }
    }
  });
  rtChannel = ch;

  rtChannel
    .on("presence", { event: "sync" }, () => {
      syncPresenceFromChannel(ch);
    })
    .on("presence", { event: "join" }, ({ key, newPresences }) => {
      const uidStr = key ? String(key) : "";
      const yaEstabaOnline = Boolean(uidStr && onlineUsersSet.has(uidStr));
      syncPresenceFromChannel(ch);
      if (
        typeof currentProfile !== "undefined" &&
        currentProfile?.rol === "admin" &&
        uidStr &&
        uidStr !== String(currentUser.id) &&
        !yaEstabaOnline
      ) {
        const p = Array.isArray(newPresences) ? newPresences[0] : null;
        const prof = typeof perfilesPorId !== "undefined" ? perfilesPorId?.[uidStr] : null;
        const nombreCompletoPerfil = prof
          ? `${prof.nombre || ""} ${prof.primer_apellido || ""}`.trim()
          : "";
        const nombre = nombreCompletoPerfil || p?.user_name || "Un usuario";
        if (typeof mostrarNotificacionFlotante === "function") {
          mostrarNotificacionFlotante({
            senderId: uidStr,
            senderName: nombre,
            previewText: "🟢 Se conectó en vivo",
            isPrivate: true,
            dedupKey: `live_online_${uidStr}`,
            liveEvent: true
          });
        }
      }
    })
    .on("presence", { event: "leave" }, ({ key, leftPresences }) => {
      const uidStr = key ? String(key) : "";
      const estabaOnline = Boolean(uidStr && onlineUsersSet.has(uidStr));
      syncPresenceFromChannel(ch);
      const sigueOnline = Boolean(uidStr && onlineUsersSet.has(uidStr));
      if (
        typeof currentProfile !== "undefined" &&
        currentProfile?.rol === "admin" &&
        uidStr &&
        uidStr !== String(currentUser.id) &&
        estabaOnline &&
        !sigueOnline
      ) {
        const p = Array.isArray(leftPresences) ? leftPresences[0] : null;
        const prof = typeof perfilesPorId !== "undefined" ? perfilesPorId?.[uidStr] : null;
        const nombreCompletoPerfil = prof
          ? `${prof.nombre || ""} ${prof.primer_apellido || ""}`.trim()
          : "";
        const nombre = nombreCompletoPerfil || p?.user_name || "Un usuario";
        if (typeof mostrarNotificacionFlotante === "function") {
          mostrarNotificacionFlotante({
            senderId: uidStr,
            senderName: nombre,
            previewText: "🔴 Se desconectó",
            isPrivate: true,
            dedupKey: `live_offline_${uidStr}`,
            liveEvent: true
          });
        }
      }
    })
    .on("broadcast", { event: "presence_event" }, ({ payload }) => {
      if (!payload?.user_id || String(payload.user_id) === String(currentUser.id)) return;
      const uidStr = String(payload.user_id);
      const isJoin = payload.status === "online";
      if (isJoin) {
        onlineUsersSet.add(uidStr);
      } else {
        onlineUsersSet.delete(uidStr);
      }
      if (typeof actualizarChipPresenciaPeer === "function") actualizarChipPresenciaPeer();
      if (typeof refrescarOpcionesSelectorMiembros === "function") refrescarOpcionesSelectorMiembros();

      if (typeof currentProfile !== "undefined" && currentProfile?.rol === "admin") {
        const prof = typeof perfilesPorId !== "undefined" ? perfilesPorId?.[uidStr] : null;
        const nombre = (prof ? `${prof.nombre || ""} ${prof.primer_apellido || ""}`.trim() : "") || payload.user_name || "Un usuario";
        if (typeof mostrarNotificacionFlotante === "function") {
          mostrarNotificacionFlotante({
            senderId: uidStr,
            senderName: nombre,
            previewText: isJoin ? "🟢 Se conectó en vivo" : "🔴 Se desconectó",
            isPrivate: true,
            dedupKey: `live_${isJoin ? "online" : "offline"}_${uidStr}`,
            liveEvent: true
          });
        }
      }
    })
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
      { event: "*", schema: "public", table: "ordenes_pases" },
      async (payload) => {
        const row = payload?.new || payload?.old;
        if (!row || !currentUser) return;
        const involucrado =
          String(row.user_id) === String(currentUser.id) ||
          currentProfile?.rol === "admin";
        if (!involucrado) return;
        if (typeof refrescarEstadoPasesEnVivo === "function") {
          await refrescarEstadoPasesEnVivo();
        } else if (typeof sincronizarOrdenesPases === "function") {
          await sincronizarOrdenesPases();
          if (typeof actualizarUIEmision === "function") actualizarUIEmision();
        }
      }
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "app_config" },
      async (payload) => {
        const row = payload?.new;
        if (row && typeof appConfig !== "undefined") {
          appConfig = { ...appConfig, ...row };
          if (typeof actualizarUIEmision === "function") actualizarUIEmision();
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
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        onlineUsersSet.add(String(currentUser.id));
        if (typeof setConnectionStatusPill === "function") {
          setConnectionStatusPill(true, "Conectado");
        }
        const nombreActual = `${currentProfile?.nombre || ""} ${currentProfile?.primer_apellido || ""}`.trim() || "Miembro";
        try {
          await ch.track({
            user_id: String(currentUser.id),
            user_name: nombreActual,
            rol: currentProfile?.rol || "user",
            online_at: new Date().toISOString()
          });
        } catch (e) {}
        try {
          await ch.send({
            type: "broadcast",
            event: "presence_event",
            payload: {
              user_id: String(currentUser.id),
              user_name: nombreActual,
              status: "online",
              ts: Date.now()
            }
          });
        } catch (e) {}
        syncPresenceFromChannel(ch);
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        if (typeof setConnectionStatusPill === "function") {
          setConnectionStatusPill(false, "Desconectado");
        }
      }
    });

  activityCleanupInterval = setInterval(() => {
    if (remoteTypingMap.size > 0) {
      renderActivityIndicator();
    }
  }, 1500);
}
