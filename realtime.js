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
  const eventName = isPrivate ? "new_private_message" : "new_message";
  await rtChannel.send({
    type: "broadcast",
    event: eventName,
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
      if (!payload?.id || payload.destinatario_id) return;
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
      if (!payload?.id || !currentUser) return;
      const participa =
        payload.remitente_id === currentUser.id ||
        payload.destinatario_id === currentUser.id;
      if (!participa) return;

      if (typeof chatMode !== "undefined" && chatMode === "private" && typeof coincideConversacionPrivada === "function") {
        if (coincideConversacionPrivada(payload) && typeof renderMensajePrivado === "function") {
          renderMensajePrivado(payload);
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
        if (!row?.id || !currentUser || document.getElementById("pmsg-" + row.id)) return;
        const participa = row.remitente_id === currentUser.id || row.destinatario_id === currentUser.id;
        if (!participa) return;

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
```[cite: 18]

---

### 2. `index.html` completo y actualizado

```html
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>EL CHAT DE SOFI</title>
  <link rel="stylesheet" href="styles.css" />
  <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
  <script id="zego-sdk-script" src="https://unpkg.com/@zegocloud/zego-uikit-prebuilt/zego-uikit-prebuilt.js" onerror="cargarZegoRespaldo()"></script>
  <script src="realtime.js"></script>
</head>
<body>

  <!-- PANTALLA DE ACCESO -->
  <div id="auth-screen">
    <div class="brand-row">
      <svg class="brand-logo" viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect width="48" height="48" rx="14" fill="#00a884" />
        <path d="M14 16h20a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-9l-6 5v-5h-5a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4Z" fill="#0b141a" />
        <path d="M27.5 19.5c-2.6 0-4.2 1.3-4.2 2.9 0 3.3 5.2 2.4 5.2 4.8 0 .9-.9 1.5-2.3 1.5-1.3 0-2.4-.5-3.2-1.1l-1.1 1.7c1 .8 2.5 1.3 4.3 1.3 2.8 0 4.5-1.4 4.5-3.3 0-3.4-5.2-2.4-5.2-4.8 0-.7.7-1.2 1.9-1.2 1.1 0 2 .3 2.8.8l1-1.7c-.9-.6-2-1-3.5-1Z" fill="#34d399" />
      </svg>
      <h1>EL CHAT DE SOFI</h1>
    </div>
    <p class="sub">Comunidad exclusiva (máx. 100 miembros)</p>

    <div class="tabs">
      <button class="tab-btn active" id="tab-login" onclick="switchTab('login')">Iniciar sesión</button>
      <button class="tab-btn" id="tab-reg" onclick="switchTab('reg')">Registrarse</button>
    </div>

    <div class="field">
      <label>Correo electrónico</label>
      <input type="email" id="auth-email" placeholder="tu@correo.com" />
    </div>
    <div class="field">
      <label>Contraseña (mínimo 6 caracteres)</label>
      <input type="password" id="auth-pass" placeholder="••••••••" />
    </div>

    <div id="reg-fields" class="hidden">
      <div class="field">
        <label>Nombre</label>
        <input type="text" id="reg-nombre" placeholder="Ej: Carlos" />
      </div>
      <div class="field">
        <label>Primer apellido</label>
        <input type="text" id="reg-apellido" placeholder="Ej: Gómez" />
      </div>
      <div class="field">
        <label>Edad</label>
        <input type="number" id="reg-edad" min="13" max="120" placeholder="Ej: 28" />
      </div>
      <div class="field">
        <label>País</label>
        <select id="reg-pais" onchange="toggleCiudad()">
          <option value="Colombia">Colombia</option>
          <option value="México">México</option>
          <option value="Argentina">Argentina</option>
          <option value="España">España</option>
          <option value="Estados Unidos">Estados Unidos</option>
          <option value="Chile">Chile</option>
          <option value="Perú">Perú</option>
          <option value="Venezuela">Venezuela</option>
          <option value="Ecuador">Ecuador</option>
          <option value="Otro">Otro país</option>
        </select>
      </div>
      <div class="field" id="ciudad-group">
        <label>Ciudad (Colombia)</label>
        <input type="text" id="reg-ciudad" placeholder="Ej: Barranquilla" />
      </div>
      <div class="field">
        <label>Foto de tu cara (obligatoria)</label>
        <input type="file" id="reg-selfie" accept="image/*" capture="user" onchange="previewSelfie(event)" />
        <div id="selfie-preview" class="selfie-preview-box hidden">
          <img id="selfie-preview-img" class="selfie-preview-img" src="" alt="Vista previa de tu foto" />
          <span style="font-size:0.8rem; color:#34d399;">Foto lista</span>
        </div>
      </div>
    </div>

    <button class="btn" id="auth-submit" onclick="handleAuth()">Entrar</button>
    <div class="error-msg" id="auth-error"></div>
  </div>

  <!-- MODAL DE REGISTRO EXITOSO -->
  <div id="register-success-modal" class="modal hidden">
    <div class="modal-box success-modal-box">
      <div class="success-icon">✓</div>
      <h3>¡Registro completado!</h3>
      <p class="success-text">Tu cuenta y tu foto quedaron registradas en EL CHAT DE SOFI. Ya puedes iniciar sesión con tu correo y contraseña.</p>
      <div id="registered-email-badge" class="success-email"></div>
      <button class="btn" onclick="irAIniciarSesionTrasRegistro()">Ir a iniciar sesión</button>
    </div>
  </div>

  <!-- PANTALLA PRINCIPAL DEL CHAT -->
  <div id="app-screen" class="hidden">
    <header>
      <div class="header-brand">
        <svg class="brand-logo" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <rect width="48" height="48" rx="14" fill="#00a884" />
          <path d="M14 16h20a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-9l-6 5v-5h-5a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4Z" fill="#0b141a" />
          <path d="M27.5 19.5c-2.6 0-4.2 1.3-4.2 2.9 0 3.3 5.2 2.4 5.2 4.8 0 .9-.9 1.5-2.3 1.5-1.3 0-2.4-.5-3.2-1.1l-1.1 1.7c1 .8 2.5 1.3 4.3 1.3 2.8 0 4.5-1.4 4.5-3.3 0-3.4-5.2-2.4-5.2-4.8 0-.7.7-1.2 1.9-1.2 1.1 0 2 .3 2.8.8l1-1.7c-.9-.6-2-1-3.5-1Z" fill="#34d399" />
        </svg>
        <div class="header-info">
          <h2>EL CHAT DE SOFI</h2>
          <span id="user-badge">Cargando...</span>
        </div>
      </div>
      <div class="header-actions">
        <button id="btn-video" class="icon-btn hidden" onclick="iniciarVideo10s()">📹 Video 10s</button>
        <button id="btn-admin" class="icon-btn hidden" onclick="abrirAdmin()">⚙️ Admin</button>
        <button class="icon-btn" onclick="cerrarSesion()">Salir</button>
      </div>
    </header>

    <div class="chat-mode-bar">
      <div class="mode-switch-group">
        <button id="pill-group" class="mode-pill active" onclick="cambiarModoChat('group')">💬 Sala general</button>
        <button id="pill-private" class="mode-pill" onclick="cambiarModoChat('private')">🔒 Privado con Sofi</button>
      </div>
      <select id="private-peer-select" class="private-target-select hidden" onchange="seleccionarUsuarioPrivado(this.value)">
        <option value="">Selecciona un miembro...</option>
      </select>
    </div>

    <div id="sofi-busy-banner" class="sofi-busy-banner hidden">
      📹 Sofi está en videollamada en este momento. Espera un momento para intentar de nuevo.
    </div>

    <div id="messages"></div>
    <div id="typing-indicator"></div>

    <div class="chat-bar">
      <button type="button" class="photo-label" title="Enviar foto de vista única" onclick="activarSelectorFotoUnica()">
        🔥 Foto 1x
      </button>
      <input type="file" id="foto-input" accept="image/*" class="hidden" onchange="enviarFotoUnica(event)" />
      <input
        type="text"
        id="msg-input"
        placeholder="Escribe un mensaje..."
        oninput="notifyTyping()"
        onkeydown="if(event.key==='Enter') enviarMensaje()"
      />
      <button class="send-btn" onclick="enviarMensaje()">Enviar</button>
    </div>
  </div>

  <!-- VISOR DE FOTO VISTA ÚNICA -->
  <div id="viewer-overlay" class="hidden" oncontextmenu="return false">
    <img id="viewer-img" src="" alt="Vista única" draggable="false" oncontextmenu="return false" />
    <p>Mantén presionado con el dedo o clic para ver. Al soltar se cierra.</p>
  </div>

  <!-- PANEL ADMINISTRADOR -->
  <div id="admin-modal" class="modal hidden">
    <div class="modal-box">
      <h3>Panel de Dueño / Admin</h3>
      <div style="margin-bottom:16px; padding:12px; background:#202c33; border-radius:10px;">
        <p style="font-size:0.9rem; margin-bottom:8px;">Videollamadas en vivo (máx. 10 segundos)</p>
        <button id="toggle-video-btn" class="btn" onclick="toggleVideoGlobal()">Activar videollamadas</button>
      </div>
      <h4 style="margin-bottom:8px; font-size:0.95rem;">Usuarios registrados</h4>
      <div id="admin-users-list">Cargando usuarios...</div>
      <button class="btn" style="background:#374151; margin-top:14px;" onclick="cerrarAdmin()">Cerrar panel</button>
    </div>
  </div>

  <!-- MODAL VIDEOLLAMADA 10 SEGUNDOS -->
  <div id="video-modal" class="modal hidden">
    <div id="video-box">
      <div id="video-timer">Tiempo restante: 10s</div>
      <div id="zego-container">
        <div id="zego-player"></div>
      </div>
      <button class="btn btn-danger" onclick="finalizarVideo()">Colgar ahora</button>
    </div>
  </div>

  <script>
    const SUPABASE_URL = "https://bnsfzzieijksyhykirbj.supabase.co";
    const SUPABASE_ANON_KEY = "sb_publishable_wMostaAoSNRMqydKsUTNFg_mpjhh_cV";

    const ZEGO_APP_ID = 786374037;
    const ZEGO_SERVER_SECRET = "9866e034acd7602c3d823f658d8e44ad";

    const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    let mode = "login";
    let currentUser = null;
    let currentProfile = null;
    let appConfig = { video_activa: false, video_duracion_seg: 10, max_usuarios: 100 };
    let activePhotoDestroy = null;
    let videoInterval = null;
    let videoStartTimeout = null;
    let zegoInstance = null;
    let isLoadingSession = false;
    let zegoRespaldoCargado = false;
    let selfiePreviewUrl = null;
    let pendingRegisteredEmail = "";
    let registroEnCurso = false;

    let chatMode = "group";
    let sofiAdminProfile = null;
    let selectedPrivatePeerId = "";
    let sofiEnLlamada = false;
    let cambiandoModoChat = false;
    let destinoFotoPendiente = "group";
    let peerFotoPendiente = "";

    function getChatModeStorageKey(uid = currentUser?.id) {
      return `sofi_chat_mode_${uid || "anon"}`;
    }

    function getPrivatePeerStorageKey(uid = currentUser?.id) {
      return `sofi_private_peer_${uid || "anon"}`;
    }

    function guardarPantallaActual(uid = currentUser?.id) {
      if (!uid) return;
      try {
        localStorage.setItem(getChatModeStorageKey(uid), chatMode === "private" ? "private" : "group");
        if (selectedPrivatePeerId) {
          localStorage.setItem(getPrivatePeerStorageKey(uid), selectedPrivatePeerId);
        }
      } catch (e) {}
    }

    function leerPantallaGuardada(uid = currentUser?.id) {
      if (!uid) return { savedMode: "group", savedPeer: "" };
      try {
        const rawMode = localStorage.getItem(getChatModeStorageKey(uid));
        const savedMode = rawMode === "private" ? "private" : "group";
        const savedPeer = localStorage.getItem(getPrivatePeerStorageKey(uid)) || "";
        return { savedMode, savedPeer };
      } catch (e) {
        return { savedMode: "group", savedPeer: "" };
      }
    }

    function mostrarModalRegistroExitoso(email) {
      pendingRegisteredEmail = email;
      document.getElementById("registered-email-badge").textContent = email;
      document.getElementById("register-success-modal").classList.remove("hidden");
    }

    function irAIniciarSesionTrasRegistro() {
      document.getElementById("register-success-modal").classList.add("hidden");
      switchTab("login");
      if (pendingRegisteredEmail) {
        document.getElementById("auth-email").value = pendingRegisteredEmail;
      }
      document.getElementById("auth-pass").value = "";
      document.getElementById("auth-pass").focus();
    }

    function previewSelfie(event) {
      const file = event.target.files[0];
      const box = document.getElementById("selfie-preview");
      const img = document.getElementById("selfie-preview-img");
      if (selfiePreviewUrl) {
        URL.revokeObjectURL(selfiePreviewUrl);
        selfiePreviewUrl = null;
      }
      if (!file) {
        box.classList.add("hidden");
        img.src = "";
        return;
      }
      selfiePreviewUrl = URL.createObjectURL(file);
      img.src = selfiePreviewUrl;
      box.classList.remove("hidden");
    }

    function getViewedPhotosKey(isPrivate = false) {
      const prefix = isPrivate ? "sofi_viewed_priv_1x_" : "sofi_viewed_1x_";
      return `${prefix}${currentUser?.id || "anon"}`;
    }

    function hasViewedPhoto(msgId, isPrivate = false) {
      try {
        const list = JSON.parse(localStorage.getItem(getViewedPhotosKey(isPrivate)) || "[]");
        return list.includes(Number(msgId));
      } catch (e) {
        return false;
      }
    }

    function markPhotoViewed(msgId, isPrivate = false) {
      try {
        const list = JSON.parse(localStorage.getItem(getViewedPhotosKey(isPrivate)) || "[]");
        if (!list.includes(Number(msgId))) {
          list.push(Number(msgId));
          localStorage.setItem(getViewedPhotosKey(isPrivate), JSON.stringify(list));
        }
      } catch (e) {}
    }

    function cargarZegoRespaldo() {
      if (zegoRespaldoCargado || window.ZegoUIKitPrebuilt) return;
      zegoRespaldoCargado = true;
      const s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/@zegocloud/zego-uikit-prebuilt/zego-uikit-prebuilt.js";
      document.head.appendChild(s);
    }

    function esperarZegoSDK(maxMs = 4000) {
      return new Promise((resolve) => {
        if (window.ZegoUIKitPrebuilt) return resolve(true);
        cargarZegoRespaldo();
        const inicio = Date.now();
        const timer = setInterval(() => {
          if (window.ZegoUIKitPrebuilt) {
            clearInterval(timer);
            resolve(true);
          } else if (Date.now() - inicio >= maxMs) {
            clearInterval(timer);
            resolve(false);
          }
        }, 150);
      });
    }

    function switchTab(newMode) {
      mode = newMode;
      document.getElementById("tab-login").classList.toggle("active", mode === "login");
      document.getElementById("tab-reg").classList.toggle("active", mode === "reg");
      document.getElementById("reg-fields").classList.toggle("hidden", mode === "login");
      document.getElementById("auth-submit").textContent = mode === "login" ? "Entrar" : "Crear cuenta";
      document.getElementById("auth-error").textContent = "";
    }

    function toggleCiudad() {
      const pais = document.getElementById("reg-pais").value;
      document.getElementById("ciudad-group").classList.toggle("hidden", pais !== "Colombia");
    }

    async function handleAuth() {
      const errEl = document.getElementById("auth-error");
      errEl.textContent = "";
      const email = document.getElementById("auth-email").value.trim();
      const password = document.getElementById("auth-pass").value;

      if (!email || password.length < 6) {
        errEl.textContent = "Ingresa un correo válido y contraseña de al menos 6 caracteres.";
        return;
      }

      if (mode === "login") {
        registroEnCurso = false;
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) errEl.textContent = "Error al entrar: " + error.message;
      } else {
        const nombre = document.getElementById("reg-nombre").value.trim();
        const primer_apellido = document.getElementById("reg-apellido").value.trim();
        const edad = parseInt(document.getElementById("reg-edad").value, 10);
        const pais = document.getElementById("reg-pais").value;
        const ciudad = pais === "Colombia" ? document.getElementById("reg-ciudad").value.trim() : null;
        const selfieFile = document.getElementById("reg-selfie").files[0];

        if (!nombre || !primer_apellido || !edad || edad < 13 || (pais === "Colombia" && !ciudad)) {
          errEl.textContent = "Completa todos los campos obligatorios correctamente.";
          return;
        }
        if (!selfieFile) {
          errEl.textContent = "Debes tomar o subir una foto de tu cara para registrarte.";
          return;
        }
        if (selfieFile.size > 4 * 1024 * 1024) {
          errEl.textContent = "La foto no debe superar los 4 MB.";
          return;
        }

        registroEnCurso = true;
        try {
          const { data, error } = await sb.auth.signUp({ email, password });
          if (error) {
            errEl.textContent = "No se pudo registrar: " + error.message;
            return;
          }
          if (data.user) {
            const ext = selfieFile.name.split(".").pop()?.toLowerCase() || "jpg";
            const selfiePath = `${data.user.id}/selfie_${Date.now()}.${ext}`;

            const { error: upErr } = await sb.storage.from("selfies-registro").upload(selfiePath, selfieFile);
            if (upErr) {
              errEl.textContent = "No se pudo subir la foto: " + upErr.message;
              await sb.auth.signOut();
              return;
            }

            const { error: profErr } = await sb.from("perfiles").insert({
              id: data.user.id,
              correo: email,
              nombre,
              primer_apellido,
              edad,
              pais,
              ciudad,
              selfie_path: selfiePath
            });
            if (profErr) {
              await sb.storage.from("selfies-registro").remove([selfiePath]);
              errEl.textContent = profErr.message.includes("maximo")
                ? "Lo sentimos, ya se alcanzó el límite de 100 usuarios."
                : "Error guardando perfil: " + profErr.message;
              await sb.auth.signOut();
              return;
            }

            await sb.auth.signOut();
            document.getElementById("auth-screen").classList.remove("hidden");
            document.getElementById("app-screen").classList.add("hidden");
            mostrarModalRegistroExitoso(email);
          }
        } finally {
          registroEnCurso = false;
        }
      }
    }

    sb.auth.onAuthStateChange(async (event, session) => {
      if (registroEnCurso) return;
      if (session?.user) {
        if (event === "SIGNED_IN" || event === "INITIAL_SESSION") {
          await cargarSesion(session.user);
        }
      } else {
        finalizarVideo();
        await desconectarTiempoReal();
        currentUser = null;
        currentProfile = null;
        document.getElementById("auth-screen").classList.remove("hidden");
        document.getElementById("app-screen").classList.add("hidden");
      }
    });

    async function cargarSesion(user) {
      if (isLoadingSession) return;
      isLoadingSession = true;
      try {
        currentUser = user;
        const { data: perfil, error } = await sb.from("perfiles").select("*").eq("id", user.id).single();
        if (error || !perfil) return;

        if (perfil.bloqueado) {
          alert("Tu cuenta ha sido suspendida por el administrador.");
          await sb.auth.signOut();
          return;
        }

        currentProfile = perfil;
        document.getElementById("auth-screen").classList.add("hidden");
        document.getElementById("app-screen").classList.remove("hidden");

        const loc = perfil.ciudad ? `${perfil.ciudad}, ${perfil.pais}` : perfil.pais;
        document.getElementById("user-badge").textContent = `${perfil.nombre} ${perfil.primer_apellido} (${perfil.edad}) • ${loc}`;

        if (perfil.rol === "admin") {
          document.getElementById("btn-admin").classList.remove("hidden");
        } else {
          document.getElementById("btn-admin").classList.add("hidden");
        }

        const { savedMode, savedPeer } = leerPantallaGuardada(user.id);
        chatMode = savedMode;
        selectedPrivatePeerId = savedPeer || "";

        await cargarSofiYContactos();
        await cargarConfig();
        actualizarModoUI();

        if (chatMode === "private") {
          await cargarMensajesPrivados();
        } else {
          await cargarMensajes();
        }

        await suscribirTiempoReal();
      } finally {
        isLoadingSession = false;
      }
    }

    async function cargarSofiYContactos() {
      const { data: admins } = await sb
        .from("perfiles")
        .select("id, nombre, primer_apellido, rol")
        .eq("rol", "admin")
        .limit(1);
      sofiAdminProfile = admins?.[0] || null;

      const select = document.getElementById("private-peer-select");
      if (currentProfile?.rol === "admin") {
        const { data: miembros } = await sb
          .from("perfiles")
          .select("id, nombre, primer_apellido, pais, ciudad")
          .neq("id", currentUser.id)
          .order("nombre", { ascending: true });

        select.innerHTML = '<option value="">Selecciona un miembro...</option>';
        const lista = miembros || [];
        lista.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m.id;
          opt.textContent = `${m.nombre} ${m.primer_apellido}`;
          select.appendChild(opt);
        });

        const existeGuardado = selectedPrivatePeerId && lista.some((m) => m.id === selectedPrivatePeerId);
        if (!existeGuardado && lista.length) {
          selectedPrivatePeerId = lista[0].id;
          guardarPantallaActual(currentUser.id);
        }
        if (selectedPrivatePeerId) {
          select.value = selectedPrivatePeerId;
        }
      } else {
        select.classList.add("hidden");
        selectedPrivatePeerId = sofiAdminProfile?.id || "";
      }
    }

    function obtenerDestinatarioPrivadoId() {
      if (currentProfile?.rol === "admin") {
        const selectVal = document.getElementById("private-peer-select")?.value || "";
        return selectVal || selectedPrivatePeerId || "";
      }
      return sofiAdminProfile?.id || selectedPrivatePeerId || "";
    }

    function actualizarModoUI() {
      const pillGroup = document.getElementById("pill-group");
      const pillPrivate = document.getElementById("pill-private");
      const peerSelect = document.getElementById("private-peer-select");
      const msgInput = document.getElementById("msg-input");

      const esPrivado = chatMode === "private";
      pillGroup.classList.toggle("active", !esPrivado);
      pillPrivate.classList.toggle("active", esPrivado);

      if (currentProfile?.rol === "admin") {
        pillPrivate.textContent = "🔒 Chats privados 1 a 1";
        peerSelect.classList.toggle("hidden", !esPrivado);
      } else {
        pillPrivate.textContent = "🔒 Privado con Sofi";
        peerSelect.classList.add("hidden");
      }

      msgInput.placeholder = esPrivado
        ? "Escribe un mensaje privado..."
        : "Escribe un mensaje...";
    }

    async function cambiarModoChat(nuevoModo) {
      if (cambiandoModoChat) return;
      cambiandoModoChat = true;
      try {
        chatMode = nuevoModo === "private" ? "private" : "group";
        guardarPantallaActual();
        actualizarModoUI();

        if (chatMode === "private") {
          if (currentProfile?.rol !== "admin" && !obtenerDestinatarioPrivadoId()) {
            await cargarSofiYContactos();
          }
          await cargarMensajesPrivados();
        } else {
          await cargarMensajes();
        }
      } finally {
        cambiandoModoChat = false;
      }
    }

    async function seleccionarUsuarioPrivado(peerId) {
      selectedPrivatePeerId = peerId || "";
      guardarPantallaActual();
      if (chatMode === "private") {
        await cargarMensajesPrivados();
      }
    }

    function coincideConversacionPrivada(msg) {
      if (!currentUser || !msg) return false;
      const peerId = obtenerDestinatarioPrivadoId();
      if (!peerId) return false;

      const par1 = msg.remitente_id === currentUser.id && msg.destinatario_id === peerId;
      const par2 = msg.remitente_id === peerId && msg.destinatario_id === currentUser.id;
      return par1 || par2;
    }

    async function cargarMensajesPrivados() {
      const cont = document.getElementById("messages");
      cont.innerHTML = "";
      if (!currentUser) return;

      const peerId = obtenerDestinatarioPrivadoId();
      if (!peerId) {
        cont.innerHTML = '<div style="text-align:center;color:#8696a0;padding:24px;font-size:0.88rem;">No se encontró el chat privado disponible en este momento.</div>';
        return;
      }

      const { data, error } = await sb
        .from("mensajes_privados")
        .select("*")
        .or(`and(remitente_id.eq.${currentUser.id},destinatario_id.eq.${peerId}),and(remitente_id.eq.${peerId},destinatario_id.eq.${currentUser.id})`)
        .order("creado_en", { ascending: true })
        .limit(100);

      if (error) {
        cont.innerHTML = `<div style="text-align:center;color:#f87171;padding:20px;font-size:0.85rem;">Error cargando chat privado: ${escapeHtml(error.message)}</div>`;
        return;
      }

      (data || []).forEach(renderMensajePrivado);
      cont.scrollTop = cont.scrollHeight;
    }

    function renderMensajePrivado(m) {
      if (!currentUser || !m?.id || document.getElementById("pmsg-" + m.id)) return;
      const cont = document.getElementById("messages");
      const esMio = m.remitente_id === currentUser.id;
      const div = document.createElement("div");
      div.id = "pmsg-" + m.id;
      div.className = "msg " + (esMio ? "out" : "in");

      const autor = esMio ? "Tú" : (currentProfile?.rol === "admin" ? "Miembro" : "Sofi");
      const hora = new Date(m.creado_en || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

      let cuerpo = "";
      if (m.vista_unica && m.foto_path) {
        if (esMio) {
          cuerpo = `<div id="ponce-${m.id}" class="once-btn viewed">🔥 Foto privada 1x enviada (no visible para ti)</div>`;
        } else if (hasViewedPhoto(m.id, true)) {
          cuerpo = `<div id="ponce-${m.id}" class="once-btn viewed">✓ Foto privada 1x abierta</div>`;
        } else {
          cuerpo = `
            <div id="ponce-${m.id}" class="once-btn"
              oncontextmenu="return false"
              onmousedown="abrirFotoPrivadaUnica(event, ${m.id}, '${m.remitente_id}', '${m.foto_path}')"
              ontouchstart="abrirFotoPrivadaUnica(event, ${m.id}, '${m.remitente_id}', '${m.foto_path}')">
              🔥 Mantén presionado para ver foto privada (1x)
            </div>`;
        }
      } else {
        cuerpo = `<div class="msg-text">${escapeHtml(m.contenido || "")}</div>`;
      }

      div.innerHTML = `
        <div class="msg-meta"><span>${escapeHtml(autor)}</span></div>
        ${cuerpo}
        <div class="msg-time">${hora}</div>
      `;
      cont.appendChild(div);
      cont.scrollTop = cont.scrollHeight;
    }

    function actualizarAvisoSofiEnLlamada() {
      const banner = document.getElementById("sofi-busy-banner");
      if (!banner) return;
      const ocupada = Boolean(sofiEnLlamada) && currentProfile?.rol !== "admin";
      banner.classList.toggle("hidden", !ocupada);
    }

    async function cargarConfig() {
      const { data } = await sb.from("app_config").select("*").eq("id", 1).single();
      if (data) {
        appConfig = data;
        actualizarUIEmision();
      }
    }

    function actualizarUIEmision() {
      const btnVid = document.getElementById("btn-video");
      if (appConfig.video_activa) {
        btnVid.classList.remove("hidden");
        btnVid.classList.add("video-on");
      } else {
        btnVid.classList.add("hidden");
        btnVid.classList.remove("video-on");
      }
      const toggleBtn = document.getElementById("toggle-video-btn");
      if (toggleBtn) {
        toggleBtn.textContent = appConfig.video_activa ? "Apagar videollamadas" : "Activar videollamadas";
        toggleBtn.classList.toggle("btn-danger", appConfig.video_activa);
      }
    }

    async function cargarMensajes() {
      const { data } = await sb
        .from("mensajes")
        .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
        .order("creado_en", { ascending: true })
        .limit(100);

      const cont = document.getElementById("messages");
      cont.innerHTML = "";
      (data || []).forEach(renderMensaje);
      cont.scrollTop = cont.scrollHeight;
    }

    function renderMensaje(m) {
      if (!currentUser || !m?.id || document.getElementById("msg-" + m.id)) return;
      const cont = document.getElementById("messages");
      const esMio = m.autor_id === currentUser.id;
      const div = document.createElement("div");
      div.id = "msg-" + m.id;
      div.className = "msg " + (esMio ? "out" : "in");

      const autor = m.perfiles ? `${m.perfiles.nombre} ${m.perfiles.primer_apellido}` : (m.autor_nombre || "Miembro");
      const hora = new Date(m.creado_en || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const adminDel = currentProfile?.rol === "admin"
        ? `<button class="del-msg" onclick="borrarMensaje(${m.id}, '${m.foto_path || ""}')">🗑️</button>`
        : "";

      let cuerpo = "";
      if (m.vista_unica && m.foto_path) {
        if (esMio) {
          cuerpo = `<div id="once-${m.id}" class="once-btn viewed">🔥 Foto de vista única enviada (no visible para ti)</div>`;
        } else if (hasViewedPhoto(m.id, false)) {
          cuerpo = `<div id="once-${m.id}" class="once-btn viewed">✓ Foto de vista única abierta</div>`;
        } else {
          cuerpo = `
            <div id="once-${m.id}" class="once-btn"
              oncontextmenu="return false"
              onmousedown="abrirFotoUnica(event, ${m.id}, '${m.autor_id}', '${m.foto_path}')"
              ontouchstart="abrirFotoUnica(event, ${m.id}, '${m.autor_id}', '${m.foto_path}')">
              🔥 Mantén presionado para ver foto (1x)
            </div>`;
        }
      } else {
        cuerpo = `<div class="msg-text">${escapeHtml(m.contenido || "")}</div>`;
      }

      div.innerHTML = `
        <div class="msg-meta"><span>${escapeHtml(autor)}</span>${adminDel}</div>
        ${cuerpo}
        <div class="msg-time">${hora}</div>
      `;
      cont.appendChild(div);
      cont.scrollTop = cont.scrollHeight;
    }

    async function enviarMensaje() {
      const input = document.getElementById("msg-input");
      const texto = input.value.trim();
      if (!texto || !currentUser) return;

      const esModoPrivado = chatMode === "private";

      if (esModoPrivado) {
        let peerId = obtenerDestinatarioPrivadoId();
        if (!peerId && currentProfile?.rol !== "admin") {
          await cargarSofiYContactos();
          peerId = obtenerDestinatarioPrivadoId();
        }
        if (!peerId) {
          alert("No se pudo identificar el destino del chat privado. Selecciona un miembro o intenta de nuevo.");
          return;
        }

        input.value = "";
        if (typingStopTimeout) clearTimeout(typingStopTimeout);
        emitActivity(null);

        const { data, error } = await sb
          .from("mensajes_privados")
          .insert({
            remitente_id: currentUser.id,
            destinatario_id: peerId,
            contenido: texto,
            vista_unica: false
          })
          .select("*")
          .single();

        if (error) {
          alert("Error enviando mensaje privado: " + error.message);
          input.value = texto;
          return;
        }
        if (data) {
          if (chatMode === "private" && coincideConversacionPrivada(data)) {
            renderMensajePrivado(data);
          }
          await broadcastNewMessage(data, true);
        }
        return;
      }

      input.value = "";
      if (typingStopTimeout) clearTimeout(typingStopTimeout);
      emitActivity(null);

      const { data, error } = await sb
        .from("mensajes")
        .insert({ autor_id: currentUser.id, contenido: texto, vista_unica: false })
        .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
        .single();

      if (error) {
        alert("Error enviando mensaje: " + error.message);
        input.value = texto;
        return;
      }

      if (data) {
        if (chatMode === "group") {
          renderMensaje(data);
        }
        await broadcastNewMessage(data, false);
      }
    }

    function esChatPrivadoActivo() {
      const pillPrivate = document.getElementById("pill-private");
      const estaMarcadaPrivada = Boolean(pillPrivate && pillPrivate.classList.contains("active"));
      return chatMode === "private" || estaMarcadaPrivada;
    }

    async function activarSelectorFotoUnica() {
      if (!currentUser) return;
      if (esChatPrivadoActivo()) {
        destinoFotoPendiente = "private";
        let peerId = obtenerDestinatarioPrivadoId();
        if (!peerId && currentProfile?.rol !== "admin") {
          await cargarSofiYContactos();
          peerId = obtenerDestinatarioPrivadoId();
        }
        if (!peerId) {
          alert("Selecciona primero un miembro en Chats privados 1 a 1 antes de enviar una foto privada.");
          return;
        }
        peerFotoPendiente = peerId;
      } else {
        destinoFotoPendiente = "group";
        peerFotoPendiente = "";
      }
      const input = document.getElementById("foto-input");
      if (input) {
        input.value = "";
        input.click();
      }
    }

    async function enviarFotoUnica(event) {
      const file = event.target.files[0];
      event.target.value = "";
      if (!file || !currentUser) return;

      const enviarComoPrivado = destinoFotoPendiente === "private" || esChatPrivadoActivo();
      destinoFotoPendiente = "group";

      if (enviarComoPrivado) {
        let peerId = peerFotoPendiente || obtenerDestinatarioPrivadoId();
        peerFotoPendiente = "";
        if (!peerId && currentProfile?.rol !== "admin") {
          await cargarSofiYContactos();
          peerId = obtenerDestinatarioPrivadoId();
        }
        if (!peerId) {
          alert("Envío cancelado: no hay un destinatario privado seleccionado.");
          return;
        }

        notifyPhotoUploading(true);
        try {
          const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
          const filePath = `privados/${currentUser.id}/${Date.now()}.${ext}`;

          const { error: upErr } = await sb.storage.from("vista-unica").upload(filePath, file);
          if (upErr) {
            alert("Error subiendo foto privada: " + upErr.message);
            return;
          }

          const { data, error: insErr } = await sb
            .from("mensajes_privados")
            .insert({
              remitente_id: currentUser.id,
              destinatario_id: peerId,
              foto_path: filePath,
              vista_unica: true
            })
            .select("*")
            .single();

          if (insErr) {
            await sb.storage.from("vista-unica").remove([filePath]);
            alert("Error guardando foto privada: " + insErr.message);
            return;
          }

          if (data) {
            if (chatMode === "private" && coincideConversacionPrivada(data)) {
              renderMensajePrivado(data);
            }
            await broadcastNewMessage(data, true);
          }
        } finally {
          notifyPhotoUploading(false);
        }
        return;
      }

      peerFotoPendiente = "";
      if (chatMode !== "group") {
        alert("Envío cancelado: el modo de chat no está en Sala general.");
        return;
      }

      notifyPhotoUploading(true);
      try {
        const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
        const filePath = `general/${currentUser.id}/${Date.now()}.${ext}`;

        const { error: upErr } = await sb.storage.from("vista-unica").upload(filePath, file);
        if (upErr) {
          alert("Error subiendo foto: " + upErr.message);
          return;
        }

        const { data, error: pubErr } = await sb
          .from("mensajes")
          .insert({
            autor_id: currentUser.id,
            foto_path: filePath,
            vista_unica: true
          })
          .select("*, perfiles(nombre, primer_apellido, pais, ciudad)")
          .single();

        if (pubErr) {
          await sb.storage.from("vista-unica").remove([filePath]);
          alert("Error enviando foto a la sala general: " + pubErr.message);
          return;
        }

        if (data) {
          if (chatMode === "group") {
            renderMensaje(data);
          }
          await broadcastNewMessage(data, false);
        }
      } finally {
        notifyPhotoUploading(false);
      }
    }

    async function abrirFotoPrivadaUnica(ev, msgId, remitenteId, fotoPath) {
      if (ev) ev.preventDefault();
      if (activePhotoDestroy) return;
      if (!currentUser || remitenteId === currentUser.id) return;

      if (hasViewedPhoto(msgId, true)) {
        alert("Ya viste esta foto privada de vista única.");
        return;
      }

      let presionado = true;
      const liberarAntes = () => { presionado = false; };
      window.addEventListener("mouseup", liberarAntes, { once: true });
      window.addEventListener("touchend", liberarAntes, { once: true });
      window.addEventListener("touchcancel", liberarAntes, { once: true });

      const { data, error } = await sb.storage.from("vista-unica").createSignedUrl(fotoPath, 60);

      window.removeEventListener("mouseup", liberarAntes);
      window.removeEventListener("touchend", liberarAntes);
      window.removeEventListener("touchcancel", liberarAntes);

      if (error || !data?.signedUrl) {
        alert("Esta foto privada ya no está disponible.");
        return;
      }
      if (!presionado) return;

      const overlay = document.getElementById("viewer-overlay");
      const img = document.getElementById("viewer-img");
      img.src = data.signedUrl;
      overlay.classList.remove("hidden");

      const cerrarVista = async () => {
        if (!activePhotoDestroy) return;
        activePhotoDestroy = null;
        overlay.classList.add("hidden");
        img.src = "";

        markPhotoViewed(msgId, true);
        const btn = document.getElementById("ponce-" + msgId);
        if (btn) {
          btn.classList.add("viewed");
          btn.onmousedown = null;
          btn.ontouchstart = null;
          btn.textContent = "✓ Foto privada 1x abierta";
        }

        if (fotoPath) {
          try {
            await sb.storage.from("vista-unica").remove([fotoPath]);
          } catch (e) {}
        }
      };

      activePhotoDestroy = cerrarVista;
      window.addEventListener("mouseup", cerrarVista, { once: true });
      window.addEventListener("touchend", cerrarVista, { once: true });
      window.addEventListener("touchcancel", cerrarVista, { once: true });
      window.addEventListener("blur", cerrarVista, { once: true });
    }

    async function abrirFotoUnica(ev, msgId, autorId, fotoPath) {
      if (ev) ev.preventDefault();
      if (activePhotoDestroy) return;
      if (!currentUser || autorId === currentUser.id) return;

      if (hasViewedPhoto(msgId, false)) {
        alert("Ya viste esta foto de vista única.");
        return;
      }

      let presionado = true;
      const liberarAntes = () => { presionado = false; };
      window.addEventListener("mouseup", liberarAntes, { once: true });
      window.addEventListener("touchend", liberarAntes, { once: true });
      window.addEventListener("touchcancel", liberarAntes, { once: true });

      const { data, error } = await sb.storage.from("vista-unica").createSignedUrl(fotoPath, 60);

      window.removeEventListener("mouseup", liberarAntes);
      window.removeEventListener("touchend", liberarAntes);
      window.removeEventListener("touchcancel", liberarAntes);

      if (error || !data?.signedUrl) {
        alert("Esta foto ya no está disponible.");
        return;
      }
      if (!presionado) return;

      const overlay = document.getElementById("viewer-overlay");
      const img = document.getElementById("viewer-img");
      img.src = data.signedUrl;
      overlay.classList.remove("hidden");

      const cerrarVista = () => {
        if (!activePhotoDestroy) return;
        activePhotoDestroy = null;
        overlay.classList.add("hidden");
        img.src = "";

        markPhotoViewed(msgId, false);
        const btn = document.getElementById("once-" + msgId);
        if (btn) {
          btn.classList.add("viewed");
          btn.onmousedown = null;
          btn.ontouchstart = null;
          btn.textContent = "✓ Foto de vista única abierta";
        }
      };

      activePhotoDestroy = cerrarVista;
      window.addEventListener("mouseup", cerrarVista, { once: true });
      window.addEventListener("touchend", cerrarVista, { once: true });
      window.addEventListener("touchcancel", cerrarVista, { once: true });
      window.addEventListener("blur", cerrarVista, { once: true });
    }

    async function borrarMensaje(id, fotoPath = "") {
      if (fotoPath) {
        await sb.storage.from("vista-unica").remove([fotoPath]);
      }
      await sb.from("mensajes").delete().eq("id", id);
    }

    async function abrirAdmin() {
      document.getElementById("admin-modal").classList.remove("hidden");
      const { data: usuarios } = await sb.from("perfiles").select("*").order("creado_en", { ascending: false });
      const list = document.getElementById("admin-users-list");
      list.innerHTML = "";

      for (const u of (usuarios || [])) {
        let selfieHtml = `<div class="admin-selfie-thumb" style="display:flex;align-items:center;justify-content:center;background:#202c33;font-size:0.7rem;">Sin foto</div>`;
        if (u.selfie_path) {
          const { data: signed, error: signErr } = await sb.storage.from("selfies-registro").createSignedUrl(u.selfie_path, 120);
          if (!signErr && signed?.signedUrl) {
            selfieHtml = `<img class="admin-selfie-thumb" src="${signed.signedUrl}" alt="Foto de ${escapeHtml(u.nombre)}" />`;
          } else {
            selfieHtml = `<div class="admin-selfie-thumb" style="display:flex;align-items:center;justify-content:center;background:#202c33;font-size:0.65rem;color:#f87171;">Error foto</div>`;
          }
        }

        const row = document.createElement("div");
        row.className = "user-row";
        const esAdmin = u.rol === "admin";
        row.innerHTML = `
          <div class="admin-user-left">
            ${selfieHtml}
            <div>
              <strong>${escapeHtml(u.nombre)} ${escapeHtml(u.primer_apellido)}</strong> (${u.edad})
              <small>${escapeHtml(u.pais)} ${u.ciudad ? "• " + escapeHtml(u.ciudad) : ""} • ${escapeHtml(u.correo)}</small>
              ${u.bloqueado ? '<span class="badge-blocked">BLOQUEADO</span>' : ""}
            </div>
          </div>
          ${esAdmin ? "<span>Dueño</span>" : `
            <button class="icon-btn" style="background:${u.bloqueado ? '#00a884' : '#ef4444'}"
              onclick="toggleBloqueo('${u.id}', ${!u.bloqueado})">
              ${u.bloqueado ? "Desbloquear" : "Bloquear"}
            </button>
          `}
        `;
        list.appendChild(row);
      }
    }

    function cerrarAdmin() {
      document.getElementById("admin-modal").classList.add("hidden");
    }

    async function toggleBloqueo(uid, bloquear) {
      await sb.from("perfiles").update({ bloqueado: bloquear }).eq("id", uid);
      abrirAdmin();
    }

    async function toggleVideoGlobal() {
      await sb.from("app_config").update({ video_activa: !appConfig.video_activa }).eq("id", 1);
    }

    async function iniciarVideo10s() {
      if (sofiEnLlamada && currentProfile?.rol !== "admin") {
        actualizarAvisoSofiEnLlamada();
        alert("Sofi está en videollamada en este momento.");
        return;
      }
      if (!ZEGO_APP_ID || !ZEGO_SERVER_SECRET) {
        alert("Falta configurar ZEGO_APP_ID y ZEGO_SERVER_SECRET en el código para abrir la cámara en vivo.");
        return;
      }
      if (!currentUser || !currentProfile) {
        alert("Espera a que cargue tu sesión antes de iniciar la videollamada.");
        return;
      }

      const sdkListo = await esperarZegoSDK(4000);
      if (!sdkListo || !window.ZegoUIKitPrebuilt) {
        alert("No se pudo cargar el kit de videollamada desde la red. Revisa tu conexión o bloqueadores de anuncios.");
        return;
      }

      finalizarVideo();

      const modal = document.getElementById("video-modal");
      const container = document.getElementById("zego-container");
      modal.classList.remove("hidden");
      container.innerHTML = '<div id="zego-player" style="width:100%;height:100%;"></div>';

      if (currentProfile?.rol === "admin") {
        sofiEnLlamada = true;
        actualizarAvisoSofiEnLlamada();
      }

      let restantes = appConfig.video_duracion_seg || 10;
      document.getElementById("video-timer").textContent = `Tiempo restante: ${restantes}s`;

      const safeUserId = String(currentUser.id).replace(/[^a-zA-Z0-9_]/g, "").slice(0, 24) || "user_1";
      const safeUserName = `${currentProfile.nombre} ${currentProfile.primer_apellido}`.trim() || "Miembro";

      videoStartTimeout = setTimeout(() => {
        const playerEl = document.getElementById("zego-player");
        if (!playerEl || modal.classList.contains("hidden")) return;

        try {
          const kitToken = ZegoUIKitPrebuilt.generateKitTokenForTest(
            Number(ZEGO_APP_ID),
            ZEGO_SERVER_SECRET,
            "sala_privada_10s",
            safeUserId,
            safeUserName
          );
          zegoInstance = ZegoUIKitPrebuilt.create(kitToken);
          zegoInstance.joinRoom({
            container: playerEl,
            scenario: { mode: ZegoUIKitPrebuilt.GroupCall },
            showPreJoinView: false,
            turnOnCameraWhenJoining: true,
            turnOnMicrophoneWhenJoining: true
          });

          videoInterval = setInterval(() => {
            restantes--;
            document.getElementById("video-timer").textContent = `Tiempo restante: ${Math.max(restantes, 0)}s`;
            if (restantes <= 0) finalizarVideo();
          }, 1000);
        } catch (err) {
          console.error("Error iniciando ZegoCloud:", err);
          alert("No se pudo iniciar la videollamada: " + (err?.message || err));
          finalizarVideo();
        }
      }, 150);
    }

    function finalizarVideo() {
      if (videoStartTimeout) {
        clearTimeout(videoStartTimeout);
        videoStartTimeout = null;
      }
      if (videoInterval) {
        clearInterval(videoInterval);
        videoInterval = null;
      }
      if (zegoInstance) {
        try {
          if (typeof zegoInstance.leaveRoom === "function") {
            zegoInstance.leaveRoom();
          }
        } catch (e) {}
        zegoInstance = null;
      }
      if (currentProfile?.rol === "admin") {
        sofiEnLlamada = false;
        actualizarAvisoSofiEnLlamada();
      }
      const container = document.getElementById("zego-container");
      if (container) container.innerHTML = '<div id="zego-player" style="width:100%;height:100%;"></div>';
      const modal = document.getElementById("video-modal");
      if (modal) modal.classList.add("hidden");
    }

    async function cerrarSesion() {
      finalizarVideo();
      await desconectarTiempoReal();
      await sb.auth.signOut();
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }
  </script>
</body>
</html>
```[cite: 19]

Sube ambos archivos (`index.html` y `realtime.js`) a tu repositorio, espera el despliegue en Vercel y recarga con `Ctrl + F5`. Si necesitas revisar algo más en estos archivos, dime y lo ajustamos.
