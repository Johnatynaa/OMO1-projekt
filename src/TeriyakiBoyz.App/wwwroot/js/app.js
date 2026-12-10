(() => {
  const state = {
    user: null,
    portalTab: "orders",
    orderFilter: "",
    selectedOrderId: null,
    designers: [],
    virtualNow: null,
    staticMode: false
  };

  const STAV_LABELS = {
    NOVA: ["Nová", "badge-neutral"],
    CEKA_NA_DOPLNENI: ["Čeká na doplnění", "badge-warn"],
    K_TRIAZI: ["K triáži", "badge-info"],
    ODMITNUTA: ["Odmítnuta", "badge-danger"],
    V_NAVRHU: ["V návrhu", "badge-info"],
    NAHLED_K_ODESLANI: ["Náhled k odeslání", "badge-warn"],
    CEKA_NA_ZPETNOU_VAZBU: ["Čeká na zpětnou vazbu", "badge-warn"],
    V_REVIZI: ["V revizi", "badge-info"],
    K_NABIDCE_PLACENE_REVIZE: ["K nabídce placené revize", "badge-warn"],
    CEKA_NA_ROZHODNUTI_O_REVIZI: ["Čeká na rozhodnutí o revizi", "badge-warn"],
    CEKA_NA_DOPLATEK: ["Čeká na doplatek", "badge-warn"],
    CEKA_NA_PLATBU: ["Čeká na platbu", "badge-warn"],
    PO_UPOMINCE: ["Po upomínce", "badge-danger"],
    K_EXPORTU: ["K exportu", "badge-info"],
    K_ODESLANI: ["K odeslání", "badge-info"],
    DOKONCENA: ["Dokončena", "badge-success"],
    ZRUSENA: ["Zrušena", "badge-danger"]
  };

  const ROLE_LABELS = {
    MANAZER: "Manažer",
    DESIGNER: "Grafický designer",
    MAJITEL: "Majitel",
    SPRAVCE: "Správce systému"
  };

  const esc = (str) => String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const fmtDateTime = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleString("cs-CZ");
  };

  const fmtDate = (d) => {
    if (!d) return "—";
    const parts = String(d).split("-");
    return parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : d;
  };

  const fmtBytes = (b) => {
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  };

  const renderBadge = (stav) => {
    const [label, cls] = STAV_LABELS[stav] || [stav, "badge-neutral"];
    return `<span class="badge ${cls}">${esc(label)}</span>`;
  };

  const toast = (message, type = "info") => {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4500);
  };

  async function detectRuntimeMode() {
    if (window.location.protocol === "file:" || window.location.hostname.endsWith("github.io")) {
      state.staticMode = true;
      return;
    }
    try {
      const res = await fetch("/api/auth/me", { credentials: "same-origin" });
      const ct = res.headers.get("content-type") || "";
      if (res.ok && ct.includes("application/json")) {
        state.staticMode = false;
        return;
      }
    } catch { /* fallback to static */ }
    state.staticMode = Boolean(window.StaticBackend);
  }

  async function api(url, options = {}) {
    if (state.staticMode && window.StaticBackend) {
      return window.StaticBackend.handle(url, options);
    }
    const res = await fetch(url, {
      credentials: "same-origin",
      ...options
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function getCurrentRoutePath() {
    if (state.staticMode) {
      const h = window.location.hash || "#/";
      return h.startsWith("#") ? (h.slice(1) || "/") : "/";
    }
    return window.location.pathname || "/";
  }

  function navigate(path) {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    if (state.staticMode) {
      const targetHash = `#${normalized}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      } else {
        renderRoute();
      }
      return;
    }
    history.pushState({}, "", normalized);
    renderRoute();
  }

  async function refreshAuth() {
    const me = await api("/api/auth/me");
    state.user = me.authenticated ? me : null;
    renderAuthChip();
  }

  async function refreshFooterClock() {
    try {
      const sim = await api("/api/simulator/state");
      state.virtualNow = sim.virtualNow;
      const el = document.getElementById("footer-clock");
      if (el) {
        const offsetText = sim.offsetHours !== 0 ? ` (posun ${sim.offsetHours > 0 ? "+" : ""}${sim.offsetHours} h)` : "";
        const modeText = state.staticMode ? "Režim: GitHub Pages (statický simulátor) · " : "Režim: ASP.NET Core backend · ";
        el.textContent = `${modeText}Systémový čas: ${fmtDateTime(sim.virtualNow)}${offsetText}`;
      }
    } catch { /* ignore */ }
  }

  function renderAuthChip() {
    const chip = document.getElementById("auth-chip");
    if (!state.user) {
      chip.innerHTML = `<span class="muted" style="color:#94a3b8;">Nepřihlášen</span>`;
      return;
    }
    chip.innerHTML = `
      <span><strong>${esc(state.user.jmeno)}</strong> · ${esc(ROLE_LABELS[state.user.role] || state.user.role)}</span>
      <button class="btn btn-sm btn-outline" id="btn-logout">Odhlásit</button>
    `;
    document.getElementById("btn-logout").onclick = async () => {
      await api("/api/auth/logout", { method: "POST" });
      state.user = null;
      state.selectedOrderId = null;
      renderAuthChip();
      toast("Odhlášeno.", "info");
      renderRoute();
    };
  }

  function setActiveNav(key) {
    document.querySelectorAll(".nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.nav === key);
    });
  }

  // ============================================================
  // ROUTER
  // ============================================================
  async function renderRoute() {
    await refreshFooterClock();
    const path = getCurrentRoutePath();

    if (path.startsWith("/doplneni/")) {
      setActiveNav("");
      return renderCustomerSupplement(path.replace("/doplneni/", ""));
    }
    if (path.startsWith("/zpetna-vazba/")) {
      setActiveNav("");
      return renderCustomerFeedback(path.replace("/zpetna-vazba/", ""));
    }
    if (path.startsWith("/rozhodnuti-revize/")) {
      setActiveNav("");
      return renderCustomerRevisionDecision(path.replace("/rozhodnuti-revize/", ""));
    }
    if (path.startsWith("/stazeni/")) {
      setActiveNav("");
      return renderCustomerDownload(path.replace("/stazeni/", ""));
    }
    if (path.startsWith("/platba/")) {
      setActiveNav("");
      return renderPaymentPage(path.replace("/platba/", ""));
    }
    if (path === "/portal") {
      setActiveNav("portal");
      return renderPortal();
    }
    if (path === "/simulator") {
      setActiveNav("simulator");
      return renderSimulator();
    }

    setActiveNav("inquiry");
    return renderInquiryForm();
  }

  // ============================================================
  // 1) VEŘEJNÝ FORMULÁŘ POPTÁVKY (FR-01..FR-05, UC-01)
  // ============================================================
  function renderInquiryForm() {
    const app = document.getElementById("app");
    const defaultDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div class="header-brand-row">
            <img src="img/teriyaki-boyz.png?v=2" alt="Teriyaki Boyz logo" class="hero-logo" width="48" height="48" style="width:48px;height:48px;object-fit:contain;" />
            <div>
              <h1>Online poptávka custom polepu (livery)</h1>
              <div class="muted">Teriyaki Boyz · Vyplňte povinná pole označená <span class="req">*</span>. Po odeslání systém automaticky ověří úplnost (AUT-01).</div>
            </div>
          </div>
          <span class="badge badge-info">UC-01 · FR-01</span>
        </div>

        <form id="inquiry-form" novalidate>
          <div class="grid-2">
            <div class="form-group">
              <label for="f-jmeno">Jméno / název týmu <span class="req">*</span></label>
              <input type="text" id="f-jmeno" name="jmeno_nazev" placeholder="např. Apex Sim Racing Team" />
            </div>
            <div class="form-group">
              <label for="f-email">Kontaktní e-mail <span class="req">*</span></label>
              <input type="email" id="f-email" name="email" placeholder="jezdec@tym.cz" />
            </div>
          </div>

          <div class="grid-2">
            <div class="form-group">
              <label for="f-adresa">Fakturační adresa <span class="req">*</span></label>
              <input type="text" id="f-adresa" name="adresa" placeholder="Závodní 123, 500 03 Hradec Králové" />
            </div>
            <div class="form-group">
              <label for="f-ico">IČO (nepovinné, 8 číslic)</label>
              <input type="text" id="f-ico" name="ico" placeholder="12345678" />
            </div>
          </div>

          <div class="grid-2">
            <div class="form-group">
              <label for="f-vuz">Typ vozu <span class="req">*</span></label>
              <input type="text" id="f-vuz" name="typ_vozu" placeholder="např. Porsche 911 GT3 R (992)" />
            </div>
            <div class="form-group">
              <label for="f-termin">Požadovaný termín dokončení <span class="req">*</span></label>
              <input type="date" id="f-termin" name="pozadovany_termin" value="${defaultDate}" />
            </div>
          </div>

          <div class="form-group">
            <label for="f-hex">HEX barvy (1 až 10 hodnot oddělených čárkou) <span class="req">*</span></label>
            <input type="text" id="f-hex" name="hex_barvy" placeholder="#E11D48, #0F172A, #FFFFFF" value="#E11D48, #0F172A, #FFFFFF" />
            <div id="hex-preview" class="swatches"></div>
          </div>

          <div class="form-group">
            <label for="f-styl">Popis stylu a zadání <span class="req">*</span></label>
            <textarea id="f-styl" name="popis_stylu" placeholder="Popište požadovaný styl polepu, umístění log, startovní číslo a atmosféru..."></textarea>
          </div>

          <div class="grid-2">
            <div class="form-group">
              <label for="f-loga">Loga (min. 1 soubor, preferovaně vektor SVG/AI/EPS/PDF) <span class="req">*</span></label>
              <input type="file" id="f-loga" name="loga" multiple />
              <div class="help-text">Povolené formáty: SVG, AI, EPS, PDF, PNG, JPG · max. 25 MB/soubor, 100 MB celkem.</div>
            </div>
            <div class="form-group">
              <label for="f-ref">Vizuální reference (min. 1 soubor) <span class="req">*</span></label>
              <input type="file" id="f-ref" name="reference" multiple />
              <div class="help-text">Fotografie reálných vozů, inspirační návrhy apod.</div>
            </div>
          </div>

          <div id="inquiry-error" class="field-error mb-1"></div>

          <div class="btn-row mt-2">
            <button type="submit" class="btn btn-primary" id="btn-submit-inquiry">Odeslat poptávku</button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-fill-demo">Předvyplnit textová pole (demo)</button>
          </div>
        </form>
      </div>

      <div id="inquiry-result"></div>
    `;

    const hexInput = document.getElementById("f-hex");
    const updateSwatches = () => {
      const vals = hexInput.value.split(/[,;\s]+/).filter(Boolean);
      document.getElementById("hex-preview").innerHTML = vals.map((v) => {
        const valid = /^#[0-9A-Fa-f]{6}$/.test(v);
        return `<span class="swatch"><span class="swatch-dot" style="background:${valid ? esc(v) : "#eee"}"></span>${esc(v)}${valid ? "" : " ⚠"}</span>`;
      }).join("");
    };
    hexInput.addEventListener("input", updateSwatches);
    updateSwatches();

    document.getElementById("btn-fill-demo").onclick = () => {
      document.getElementById("f-jmeno").value = "Apex Sim Racing";
      document.getElementById("f-email").value = "jezdec@apexsim.cz";
      document.getElementById("f-adresa").value = "Okruhová 42, 500 03 Hradec Králové";
      document.getElementById("f-ico").value = "12345678";
      document.getElementById("f-vuz").value = "Ferrari 296 GT3";
      document.getElementById("f-hex").value = "#E11D48, #111827, #F8FAFC";
      document.getElementById("f-styl").value = "Agresivní moderní endurance polep v matné černé s karmínovými pruhy a výrazným startovním číslem #27.";
      updateSwatches();
      toast("Textová pole předvyplněna. Přiložte alespoň 1 logo a 1 referenci.", "info");
    };

    document.getElementById("inquiry-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("inquiry-error");
      errEl.textContent = "";

      const fd = new FormData(e.target);
      try {
        const res = await api("/api/public/inquiries", { method: "POST", body: fd });
        const resultBox = document.getElementById("inquiry-result");
        if (res.stav === "K_TRIAZI") {
          resultBox.innerHTML = `
            <div class="alert alert-success">
              <strong>Poptávka přijata a ověřena!</strong><br/>
              Číslo zakázky: <strong class="mono">${esc(res.cislo)}</strong> · Stav: ${renderBadge(res.stav)}<br/>
              Potvrzení přijetí bylo odesláno na Váš e-mail (najdete jej v záložce <em>Simulátor</em>). Manažer nyní provede triáž zakázky.
            </div>`;
        } else {
          resultBox.innerHTML = `
            <div class="alert alert-warn">
              <strong>Poptávka ${esc(res.cislo)} vyžaduje doplnění!</strong><br/>
              Stav: ${renderBadge(res.stav)} · Automatická kontrola (AUT-01) nalezla chybějící nebo neplatné údaje a odeslala Vám e-mail s výzvou k doplnění.<br/>
              <div class="mt-1">
                <a href="${esc(res.doplneniOdkaz)}" class="btn btn-sm btn-primary" id="go-supplement">Otevřít odkaz pro doplnění</a>
              </div>
            </div>`;
          document.getElementById("go-supplement").onclick = (ev) => {
            ev.preventDefault();
            navigate(res.doplneniOdkaz);
          };
        }
        toast(`Vytvořena zakázka ${res.cislo} (${res.stav})`, "success");
      } catch (err) {
        errEl.textContent = err.message;
        toast(err.message, "error");
      }
    });
  }

  // ============================================================
  // 2) ZÁKAZNICKÉ TOKENOVÉ STRÁNKY (FR-04, FR-11, FR-15, FR-22)
  // ============================================================
  function render404(msg = "Zadaný zákaznický odkaz je neplatný nebo neexistuje (HTTP 404).") {
    document.getElementById("app").innerHTML = `
      <div class="card">
        <h1>404 – Odkaz nenalezen</h1>
        <div class="alert alert-danger mt-2">${esc(msg)}</div>
        <button class="btn btn-outline" id="btn-home-404">Zpět na formulář poptávky</button>
      </div>`;
    document.getElementById("btn-home-404").onclick = () => navigate("/");
  }

  async function renderCustomerSupplement(token) {
    const app = document.getElementById("app");
    let data;
    try {
      data = await api(`/api/public/token/${encodeURIComponent(token)}`);
    } catch {
      return render404();
    }

    const f = data.formData;
    const errsHtml = data.chybyKontroly.length
      ? `<div class="alert alert-danger"><strong>Nalezené nedostatky k doplnění:</strong><ul>${data.chybyKontroly.map((e) => `<li><strong>${esc(e.pole)}:</strong> ${esc(e.popis)}</li>`).join("")}</ul></div>`
      : "";

    if (data.stav !== "CEKA_NA_DOPLNENI") {
      app.innerHTML = `
        <div class="card">
          <h1>Zakázka ${esc(data.cislo)}</h1>
          <p>Aktuální stav: ${renderBadge(data.stav)}</p>
          <div class="alert alert-info">Tato zakázka aktuálně nevyžaduje doplnění údajů.</div>
        </div>`;
      return;
    }

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h1>Doplnění údajů k poptávce ${esc(data.cislo)}</h1>
            <div class="muted">FR-04 · Opravte nebo doplňte vyznačené údaje. Po odeslání se znovu spustí automatická kontrola.</div>
          </div>
          ${renderBadge(data.stav)}
        </div>
        ${errsHtml}
        <form id="supplement-form" novalidate>
          <div class="grid-2">
            <div class="form-group">
              <label>Jméno / název týmu <span class="req">*</span></label>
              <input type="text" name="jmeno_nazev" value="${esc(f.jmenoNazev)}" />
            </div>
            <div class="form-group">
              <label>Kontaktní e-mail <span class="req">*</span></label>
              <input type="email" name="email" value="${esc(f.email)}" />
            </div>
          </div>
          <div class="grid-2">
            <div class="form-group">
              <label>Fakturační adresa <span class="req">*</span></label>
              <input type="text" name="adresa" value="${esc(f.adresa)}" />
            </div>
            <div class="form-group">
              <label>IČO</label>
              <input type="text" name="ico" value="${esc(f.ico || "")}" />
            </div>
          </div>
          <div class="grid-2">
            <div class="form-group">
              <label>Typ vozu <span class="req">*</span></label>
              <input type="text" name="typ_vozu" value="${esc(f.typVozu)}" />
            </div>
            <div class="form-group">
              <label>Požadovaný termín <span class="req">*</span></label>
              <input type="date" name="pozadovany_termin" value="${esc(f.pozadovanyTermin || "")}" />
            </div>
          </div>
          <div class="form-group">
            <label>HEX barvy <span class="req">*</span></label>
            <input type="text" name="hex_barvy" value="${esc((f.hexBarvy || []).join(", "))}" />
          </div>
          <div class="form-group">
            <label>Popis stylu <span class="req">*</span></label>
            <textarea name="popis_stylu">${esc(f.popisStylu)}</textarea>
          </div>
          <div class="grid-2">
            <div class="form-group">
              <label>Doplnit loga (již nahráno: ${f.pocetLog})</label>
              <input type="file" name="loga" multiple />
            </div>
            <div class="form-group">
              <label>Doplnit vizuální reference (již nahráno: ${f.pocetReferenci})</label>
              <input type="file" name="reference" multiple />
            </div>
          </div>
          <div id="supp-err" class="field-error mb-1"></div>
          <button type="submit" class="btn btn-primary">Odeslat doplněné údaje</button>
        </form>
      </div>`;

    document.getElementById("supplement-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      document.getElementById("supp-err").textContent = "";
      try {
        const res = await api(`/api/public/token/${encodeURIComponent(token)}/supplement`, {
          method: "POST",
          body: new FormData(e.target)
        });
        toast(`Doplnění uloženo (validace #${res.pocetValidaci}, stav: ${res.stav})`, "success");
        renderCustomerSupplement(token);
      } catch (err) {
        document.getElementById("supp-err").textContent = err.message;
        toast(err.message, "error");
      }
    });
  }

  async function renderCustomerFeedback(token) {
    const app = document.getElementById("app");
    let data;
    try {
      data = await api(`/api/public/token/${encodeURIComponent(token)}`);
    } catch {
      return render404();
    }

    const kolo = data.aktualniKolo;
    if (!kolo) {
      app.innerHTML = `<div class="card"><h1>Zakázka ${esc(data.cislo)}</h1><div class="alert alert-info">Náhled zatím nebyl odeslán.</div></div>`;
      return;
    }

    const previewsHtml = `
      <div class="preview-gallery">
        ${kolo.nahledy.map((n) => `
          <div class="preview-card">
            <img src="${esc(n.url)}" alt="${esc(n.nazevSouboru)}" />
            <div class="caption"><a href="${esc(n.url)}" target="_blank">${esc(n.nazevSouboru)}</a></div>
          </div>`).join("")}
      </div>`;

    if (kolo.rozhodnuti) {
      app.innerHTML = `
        <div class="card">
          <div class="card-header">
            <h1>Zpětná vazba – ${esc(data.cislo)} (Kolo #${kolo.poradi})</h1>
            ${renderBadge(data.stav)}
          </div>
          <div class="alert alert-info">
            <strong>Zpětná vazba k tomuto kolu již byla odeslána.</strong> Rozhodnutí: <strong>${esc(kolo.rozhodnuti)}</strong>.
          </div>
          ${data.aktivniFaktura?.platebniOdkaz ? `
            <div class="alert alert-success">
              Byla vystavena faktura č. <strong>${esc(data.aktivniFaktura.cislo)}</strong> na <strong>${esc(data.aktivniFaktura.castkaText)}</strong> (splatnost ${fmtDate(data.aktivniFaktura.splatnost)}).
              <div class="mt-1"><a href="${esc(data.aktivniFaktura.platebniOdkaz)}" class="btn btn-sm btn-primary" id="go-pay-link">Přejít k platbě</a></div>
            </div>` : ""}
          ${previewsHtml}
        </div>`;
      const payLink = document.getElementById("go-pay-link");
      if (payLink) payLink.onclick = (e) => { e.preventDefault(); navigate(data.aktivniFaktura.platebniOdkaz); };
      return;
    }

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h1>Posouzení 3D náhledu – ${esc(data.cislo)} (Kolo #${kolo.poradi})</h1>
            <div class="muted">Čerpáno bezplatných revizí: ${data.pocetBezplatnychRevizi} z ${data.limitBezplatnychRevizi}. Formulář lze za toto kolo odeslat pouze jednou.</div>
          </div>
          ${renderBadge(data.stav)}
        </div>

        <h3>Náhledy návrhu</h3>
        ${previewsHtml}

        <form id="feedback-form" class="mt-2">
          <div class="form-group">
            <label>Vaše rozhodnutí <span class="req">*</span></label>
            <div class="btn-row">
              <label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;">
                <input type="radio" name="rozhodnuti" value="SCHVALENO" checked /> Schvaluji návrh (spustí fakturaci)
              </label>
              <label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;cursor:pointer;">
                <input type="radio" name="rozhodnuti" value="PRIPOMINKY" /> Mám připomínky (konsolidovaný souhrn)
              </label>
            </div>
          </div>

          <div id="points-section" style="display:none;">
            <label style="font-weight:600;font-size:0.86rem;">Body připomínek (uveďte všechny změny najednou, min. 1 bod) <span class="req">*</span></label>
            <div id="points-list" class="mt-1"></div>
            <button type="button" class="btn btn-sm btn-outline mt-1" id="btn-add-point">+ Přidat další bod</button>
          </div>

          <div id="fb-err" class="field-error mt-1"></div>
          <div class="mt-2">
            <button type="submit" class="btn btn-primary">Odeslat zpětnou vazbu</button>
          </div>
        </form>
      </div>`;

    const pointsSection = document.getElementById("points-section");
    const pointsList = document.getElementById("points-list");

    const addPointInput = (val = "") => {
      const row = document.createElement("div");
      row.className = "feedback-point-row";
      row.innerHTML = `<input type="text" class="fb-point" placeholder="Popište požadovanou změnu..." value="${esc(val)}" /><button type="button" class="btn btn-sm btn-outline">✕</button>`;
      row.querySelector("button").onclick = () => row.remove();
      pointsList.appendChild(row);
    };
    addPointInput();

    document.getElementById("btn-add-point").onclick = () => addPointInput();
    document.querySelectorAll('input[name="rozhodnuti"]').forEach((r) => {
      r.addEventListener("change", () => {
        pointsSection.style.display = r.value === "PRIPOMINKY" && r.checked ? "block" : "none";
      });
    });

    document.getElementById("feedback-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      document.getElementById("fb-err").textContent = "";
      const rozhodnuti = document.querySelector('input[name="rozhodnuti"]:checked').value;
      const pripominky = Array.from(document.querySelectorAll(".fb-point")).map((i) => i.value.trim()).filter(Boolean);
      try {
        const res = await api(`/api/public/token/${encodeURIComponent(token)}/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rozhodnuti, pripominky })
        });
        toast(`Zpětná vazba odeslána (stav: ${res.stav})`, "success");
        renderCustomerFeedback(token);
      } catch (err) {
        document.getElementById("fb-err").textContent = err.message;
        toast(err.message, "error");
      }
    });
  }

  async function renderCustomerRevisionDecision(token) {
    const app = document.getElementById("app");
    let data;
    try {
      data = await api(`/api/public/token/${encodeURIComponent(token)}`);
    } catch {
      return render404();
    }

    const nab = data.nabidkaRevize;
    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h1>Rozhodnutí o placené revizi – ${esc(data.cislo)}</h1>
          ${renderBadge(data.stav)}
        </div>
        ${!nab ? `<div class="alert alert-info">Žádná nabídka placené revize nebyla nalezena.</div>` : `
          <p>Bezplatné revize byly vyčerpány (${data.pocetBezplatnychRevizi}/${data.limitBezplatnychRevizi}).</p>
          <div class="alert alert-info">
            Navržená cena dodatečné placené revize: <strong>${esc(nab.cenaText)}</strong>
          </div>
          ${data.stav === "CEKA_NA_ROZHODNUTI_O_REVIZI" ? `
            <div class="btn-row">
              <button class="btn btn-success" id="btn-rev-yes">Souhlasím (vystavit doplatkovou fakturu)</button>
              <button class="btn btn-danger" id="btn-rev-no">Nesouhlasím (zrušit zakázku)</button>
            </div>
          ` : `
            <div class="alert alert-warn">Rozhodnutí bylo zaznamenáno: <strong>${esc(nab.rozhodnuti || "—")}</strong>.</div>
            ${data.aktivniFaktura?.platebniOdkaz ? `<a href="${esc(data.aktivniFaktura.platebniOdkaz)}" class="btn btn-primary" id="go-rev-pay">Uhradit doplatkovou fakturu (${esc(data.aktivniFaktura.castkaText)})</a>` : ""}
          `}
        `}
      </div>`;

    const yes = document.getElementById("btn-rev-yes");
    const no = document.getElementById("btn-rev-no");
    const pay = document.getElementById("go-rev-pay");
    if (pay) pay.onclick = (e) => { e.preventDefault(); navigate(data.aktivniFaktura.platebniOdkaz); };

    const decide = async (rozhodnuti) => {
      try {
        const res = await api(`/api/public/token/${encodeURIComponent(token)}/revision-decision`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rozhodnuti })
        });
        toast(`Rozhodnutí uloženo (${res.stav})`, "success");
        renderCustomerRevisionDecision(token);
      } catch (err) {
        toast(err.message, "error");
      }
    };
    if (yes) yes.onclick = () => decide("SOUHLAS");
    if (no) no.onclick = () => decide("NESOUHLAS");
  }

  async function renderCustomerDownload(token) {
    const app = document.getElementById("app");
    let data;
    try {
      data = await api(`/api/public/token/${encodeURIComponent(token)}`);
    } catch {
      return render404();
    }

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h1>Finální soubory – ${esc(data.cislo)}</h1>
          ${renderBadge(data.stav)}
        </div>
        ${data.stav !== "DOKONCENA"
          ? `<div class="alert alert-warn">Finální soubory nejsou k dispozici (zakázka není dokončena).</div>`
          : `
            <div class="alert alert-success">Děkujeme za spolupráci! Níže si můžete stáhnout všechny finální soubory Vašeho polepu.</div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Soubor</th><th>Velikost</th><th>Akce</th></tr></thead>
                <tbody>
                  ${data.finalniSoubory.map((f) => `
                    <tr>
                      <td>${esc(f.nazevSouboru)}</td>
                      <td>${fmtBytes(f.velikostB)}</td>
                      <td><a class="btn btn-sm btn-primary" href="${esc(f.url)}" download>Stáhnout</a></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>
          `}
      </div>`;
  }

  async function renderPaymentPage(vs) {
    const app = document.getElementById("app");
    let inv;
    try {
      inv = await api(`/api/public/payment/${encodeURIComponent(vs)}`);
    } catch {
      return render404("Faktura s tímto variabilním symbolem nebyla nalezena.");
    }

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h1>Platební brána (Simulátor IF-02)</h1>
            <div class="muted">Faktura č. <strong class="mono">${esc(inv.vs)}</strong> (${esc(inv.typ)}) · Zakázka ${esc(inv.zakazkaCislo)}</div>
          </div>
          <span class="badge ${inv.stav === "UHRAZENA" ? "badge-success" : inv.stav === "ZRUSENA" ? "badge-danger" : "badge-warn"}">${esc(inv.stav)}</span>
        </div>

        <div class="grid-2">
          <div>
            <p><strong>Odběratel:</strong> ${esc(inv.odberatelJmeno)}<br/>
            <strong>Adresa:</strong> ${esc(inv.odberatelAdresa)}${inv.odberatelIco ? `<br/><strong>IČO:</strong> ${esc(inv.odberatelIco)}` : ""}</p>
          </div>
          <div>
            <p><strong>Částka k úhradě:</strong> <span style="font-size:1.3rem;font-weight:800;">${esc(inv.castkaText)}</span><br/>
            <strong>Vystaveno:</strong> ${fmtDate(inv.vystaveno)} · <strong>Splatnost:</strong> ${fmtDate(inv.splatnost)}</p>
          </div>
        </div>

        ${inv.stav === "VYSTAVENA" || inv.stav === "PO_SPLATNOSTI" ? `
          <div class="btn-row mt-2">
            <button class="btn btn-success" id="btn-pay-full">Zaplatit plnou částku (${esc(inv.castkaText)})</button>
            <button class="btn btn-outline btn-sm" id="btn-pay-partial">Simulovat nižší částku (test nespárované platby)</button>
          </div>
        ` : inv.stav === "UHRAZENA"
          ? `<div class="alert alert-success mt-1">Faktura je uhrazena a spárována. Zakázka byla posunuta do další fáze.</div>`
          : `<div class="alert alert-danger mt-1">Faktura byla zrušena a nelze ji uhradit.</div>`}
      </div>`;

    const fullBtn = document.getElementById("btn-pay-full");
    const partBtn = document.getElementById("btn-pay-partial");
    if (fullBtn) fullBtn.onclick = async () => {
      const res = await api(`/api/public/payment/${encodeURIComponent(vs)}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ castka: inv.castka })
      });
      toast(`Platba zpracována: ${res.stav}`, "success");
      renderPaymentPage(vs);
    };
    if (partBtn) partBtn.onclick = async () => {
      const res = await api(`/api/public/payment/${encodeURIComponent(vs)}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ castka: Math.max(1, inv.castka - 500) })
      });
      toast(`Výsledek platby: ${res.stav} (${res.poznamka})`, "info");
      renderPaymentPage(vs);
    };
  }

  // ============================================================
  // 3) INTERNÍ PORTÁL (4 ROLE: MANAŽER, DESIGNER, MAJITEL, SPRÁVCE)
  // ============================================================
  async function renderPortal() {
    if (!state.user) {
      return renderLogin();
    }

    const role = state.user.role;
    const tabs = [];
    if (role !== "SPRAVCE") tabs.push({ id: "orders", label: role === "DESIGNER" ? "Moje zakázky" : "Přehled zakázek" });
    if (role === "MANAZER" || role === "MAJITEL") tabs.push({ id: "payments", label: "Nespárované platby" });
    if (role === "MANAZER" || role === "MAJITEL") tabs.push({ id: "metrics", label: "Report metrik TO-BE" });
    if (role === "SPRAVCE" || role === "MAJITEL") tabs.push({ id: "settings", label: "Pravidla procesu" });
    if (role === "SPRAVCE") tabs.push({ id: "users", label: "Uživatelé" });

    if (!tabs.some((t) => t.id === state.portalTab)) {
      state.portalTab = tabs[0].id;
    }

    const app = document.getElementById("app");
    app.innerHTML = `
      <div class="subtabs">
        ${tabs.map((t) => `<button class="subtab ${state.portalTab === t.id ? "active" : ""}" data-tab="${t.id}">${esc(t.label)}</button>`).join("")}
      </div>
      <div id="portal-body"></div>
    `;

    app.querySelectorAll(".subtab").forEach((b) => {
      b.onclick = () => {
        state.portalTab = b.dataset.tab;
        state.selectedOrderId = null;
        renderPortal();
      };
    });

    if (state.portalTab === "orders") return renderOrdersView();
    if (state.portalTab === "payments") return renderUnmatchedPayments();
    if (state.portalTab === "metrics") return renderMetricsView();
    if (state.portalTab === "settings") return renderSettingsView();
    if (state.portalTab === "users") return renderUsersView();
  }

  function renderLogin() {
    const app = document.getElementById("app");
    app.innerHTML = `
      <div class="card" style="max-width:520px;margin:10px auto;">
        <div class="card-header">
          <div class="header-brand-row">
            <img src="img/teriyaki-boyz.png?v=2" alt="Teriyaki Boyz logo" class="hero-logo" width="48" height="48" style="width:48px;height:48px;object-fit:contain;" />
            <div>
              <h1>Přihlášení do interního portálu</h1>
              <div class="muted">FR-26 · Přístup podle matice oprávnění (Manažer, Designer, Majitel, Správce).</div>
            </div>
          </div>
        </div>

        <form id="login-form">
          <div class="form-group">
            <label for="l-email">E-mail</label>
            <input type="email" id="l-email" required placeholder="manazer@teriyakiboyz.cz" />
          </div>
          <div class="form-group">
            <label for="l-pass">Heslo</label>
            <input type="password" id="l-pass" required placeholder="••••••••" />
          </div>
          <div id="login-err" class="field-error mb-1"></div>
          <button type="submit" class="btn btn-primary">Přihlásit se</button>
        </form>

        <div class="mt-2" style="border-top:1px solid var(--border);padding-top:12px;">
          <div class="muted mb-1"><strong>Demo účty pro rychlé přihlášení:</strong></div>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-outline demo-login" data-e="manazer@teriyakiboyz.cz" data-p="manazer123">Manažer</button>
            <button type="button" class="btn btn-sm btn-outline demo-login" data-e="designer@teriyakiboyz.cz" data-p="designer123">Grafický designer</button>
            <button type="button" class="btn btn-sm btn-outline demo-login" data-e="majitel@teriyakiboyz.cz" data-p="majitel123">Majitel</button>
            <button type="button" class="btn btn-sm btn-outline demo-login" data-e="spravce@teriyakiboyz.cz" data-p="spravce123">Správce systému</button>
          </div>
        </div>
      </div>`;

    const doLogin = async (email, password) => {
      document.getElementById("login-err").textContent = "";
      try {
        await api("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
        await refreshAuth();
        toast(`Přihlášen jako ${state.user.jmeno}`, "success");
        renderPortal();
      } catch (err) {
        document.getElementById("login-err").textContent = err.message;
      }
    };

    document.getElementById("login-form").addEventListener("submit", (e) => {
      e.preventDefault();
      doLogin(document.getElementById("l-email").value, document.getElementById("l-pass").value);
    });

    app.querySelectorAll(".demo-login").forEach((b) => {
      b.onclick = () => doLogin(b.dataset.e, b.dataset.p);
    });
  }

  async function renderOrdersView() {
    if (state.selectedOrderId) {
      return renderOrderDetail(state.selectedOrderId);
    }

    const body = document.getElementById("portal-body");
    const url = state.orderFilter ? `/api/orders?stav=${encodeURIComponent(state.orderFilter)}` : "/api/orders";
    const orders = await api(url);

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>${state.user.role === "DESIGNER" ? "Moje přidělené zakázky" : "Přehled zakázek (FR-23)"}</h2>
            <div class="muted">Celkem zobrazeno: ${orders.length} zakázek</div>
          </div>
          <div class="btn-row">
            <select id="filter-stav" style="width:auto;min-width:210px;">
              <option value="">— Všechny stavy —</option>
              ${Object.entries(STAV_LABELS).map(([k, [lbl]]) => `<option value="${k}" ${state.orderFilter === k ? "selected" : ""}>${esc(lbl)} (${k})</option>`).join("")}
            </select>
            <button class="btn btn-sm btn-outline" id="btn-refresh-orders">Obnovit</button>
          </div>
        </div>

        ${orders.length === 0 ? `<div class="alert alert-info">Žádné zakázky neodpovídají zvolenému filtru.</div>` : `
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Číslo</th>
                  <th>Zákazník</th>
                  <th>Vůz</th>
                  <th>Stav</th>
                  <th>Dní ve stavu</th>
                  <th>Termín</th>
                  <th>Cena</th>
                  <th>Designer</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                ${orders.map((o) => `
                  <tr>
                    <td class="mono"><strong>${esc(o.cislo)}</strong></td>
                    <td>${esc(o.zakaznikJmeno)}${o.upozorneni.length ? `<div class="badge badge-warn mt-1">⚠ ${esc(o.upozorneni[0])}</div>` : ""}${o.chybaOdeslaniEmailu ? `<div class="badge badge-danger mt-1">Chyba e-mailu</div>` : ""}</td>
                    <td>${esc(o.typVozu || "—")}</td>
                    <td>${renderBadge(o.stav)}</td>
                    <td>${o.dnuVStavu} dnů</td>
                    <td>${fmtDate(o.potvrzenyTermin || o.pozadovanyTermin)}</td>
                    <td>${esc(o.cenaText || "—")}</td>
                    <td>${esc(o.designerJmeno || "—")}</td>
                    <td><button class="btn btn-sm btn-dark open-order" data-id="${o.id}">Detail</button></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        `}
      </div>`;

    document.getElementById("filter-stav").onchange = (e) => {
      state.orderFilter = e.target.value;
      renderOrdersView();
    };
    document.getElementById("btn-refresh-orders").onclick = () => renderOrdersView();
    body.querySelectorAll(".open-order").forEach((b) => {
      b.onclick = () => {
        state.selectedOrderId = b.dataset.id;
        renderOrderDetail(b.dataset.id);
      };
    });
  }

  async function renderOrderDetail(orderId) {
    const body = document.getElementById("portal-body");
    const o = await api(`/api/orders/${orderId}`);
    if (state.user.role === "MANAZER" && state.designers.length === 0) {
      state.designers = await api("/api/designers");
    }

    const role = state.user.role;
    const warnings = o.chybyKontroly.filter((c) => c.zavaznost === "UPOZORNENI");
    const latestErrors = o.chybyKontroly.filter((c) => c.pruchod === o.pocetValidaci && c.zavaznost === "CHYBA");

    let actionPanel = "";

    // MANAŽER: Triáž (UC-02)
    if (role === "MANAZER" && o.stav === "K_TRIAZI") {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>Triáž zakázky (UC-02 · FR-06 / FR-07)</h2></div>
          <div class="grid-2">
            <div>
              <h3>Přijmout zakázku</h3>
              <form id="triage-accept-form" class="mt-1">
                <div class="form-group">
                  <label>Rozsah prací <span class="req">*</span></label>
                  <textarea id="t-rozsah" placeholder="Specifikace rozsahu polepu a výstupů...">Kompletní custom polep dle schváleného briefu včetně 3D náhledu a finálních textur.</textarea>
                </div>
                <div class="grid-2">
                  <div class="form-group">
                    <label>Potvrzený termín <span class="req">*</span></label>
                    <input type="date" id="t-termin" value="${esc(o.pozadovanyTermin || "")}" />
                  </div>
                  <div class="form-group">
                    <label>Cena zakázky (CZK) <span class="req">*</span></label>
                    <input type="number" id="t-cena" min="1" step="0.01" placeholder="2500" />
                  </div>
                </div>
                <div class="form-group">
                  <label>Přidělit grafického designera <span class="req">*</span></label>
                  <select id="t-designer">
                    <option value="">— Vyberte designera —</option>
                    ${state.designers.map((d) => `<option value="${d.id}">${esc(d.jmeno)}</option>`).join("")}
                  </select>
                </div>
                <div class="form-group">
                  <label>Posouzení kapacity (poznámka)</label>
                  <input type="text" id="t-kapacita" value="Kapacita potvrzena." />
                </div>
                <button type="submit" class="btn btn-success">Přijmout zakázku</button>
              </form>
            </div>
            <div>
              <h3>Odmítnout zakázku</h3>
              <form id="triage-reject-form" class="mt-1">
                <div class="form-group">
                  <label>Zdůvodnění odmítnutí (min. 20 znaků) <span class="req">*</span></label>
                  <textarea id="t-odmitnuti" placeholder="Uveďte jasné zdůvodnění pro zákazníka (alespoň 20 znaků)..."></textarea>
                </div>
                <button type="submit" class="btn btn-danger">Odmítnout zakázku</button>
              </form>
            </div>
          </div>
        </div>`;
    }

    // DESIGNER: Nahrání 3D náhledu (UC-03 / UC-05)
    if (role === "DESIGNER" && (o.stav === "V_NAVRHU" || o.stav === "V_REVIZI")) {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>${o.stav === "V_REVIZI" ? "Zapracovat souhrn připomínek (UC-05)" : "Nahrát návrh a 3D náhled (UC-03)"}</h2></div>
          ${o.interniPoznamka ? `<div class="alert alert-warn"><strong>Interní poznámka:</strong> ${esc(o.interniPoznamka)}</div>` : ""}
          <form id="preview-upload-form">
            <div class="form-group">
              <label>Render 3D náhledu (min. 1 obrázek PNG/JPG) <span class="req">*</span></label>
              <input type="file" name="nahledy" accept=".png,.jpg,.jpeg" multiple />
            </div>
            <button type="submit" class="btn btn-primary">Nahrát náhled a označit „Připraveno k odeslání“</button>
          </form>
          <div class="mt-2" style="border-top:1px solid var(--border);padding-top:10px;">
            <form id="designer-note-form" class="btn-row">
              <input type="text" id="d-note" placeholder="Interní dotaz manažerovi (UC-05 A1)..." style="flex:1;min-width:220px;" />
              <button type="submit" class="btn btn-sm btn-outline">Uložit dotaz</button>
            </form>
          </div>
        </div>`;
    }

    // MANAŽER: Odeslání náhledu zákazníkovi (FR-10)
    if (role === "MANAZER" && o.stav === "NAHLED_K_ODESLANI") {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>Odeslání 3D náhledu zákazníkovi (FR-10)</h2></div>
          <p>Designer nahrál nový náhled. Zkontrolujte jej v sekci příloh a odešlete zákazníkovi se strukturovaným formulářem zpětné vazby, nebo jej vraťte designerovi.</p>
          <div class="btn-row">
            <button class="btn btn-primary" id="btn-send-preview">Odeslat náhled a formulář zpětné vazby</button>
            <input type="text" id="ret-prev-note" placeholder="Poznámka při vrácení designerovi..." style="max-width:280px;" />
            <button class="btn btn-outline" id="btn-return-preview">Vrátit designerovi</button>
          </div>
        </div>`;
    }

    // MANAŽER: Nabídka placené revize (UC-06 / FR-14)
    if (role === "MANAZER" && o.stav === "K_NABIDCE_PLACENE_REVIZE") {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>Nabídka placené revize (UC-06 · FR-14)</h2></div>
          <p>Bezplatné revize (${o.pocetBezplatnychRevizi}/${o.limitBezplatnychRevizi}) byly vyčerpány. Stanovte cenu placené revize a odešlete nabídku zákazníkovi.</p>
          <form id="paid-rev-form" class="btn-row">
            <input type="number" id="pr-cena" min="1" step="0.01" placeholder="Cena v CZK (např. 600)" style="max-width:220px;" />
            <button type="submit" class="btn btn-primary">Odeslat nabídku placené revize</button>
          </form>
        </div>`;
    }

    // DESIGNER: Export finálních souborů (UC-08 / FR-21 – dostupné jen ve stavu K_EXPORTU!)
    if (role === "DESIGNER" && o.stav === "K_EXPORTU") {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>Export a kontrola finálních souborů (UC-08 · FR-21)</h2></div>
          ${o.interniPoznamka ? `<div class="alert alert-warn"><strong>Poznámka manažera:</strong> ${esc(o.interniPoznamka)}</div>` : ""}
          <form id="final-export-form">
            <div class="form-group">
              <label>Finální soubory polepu (min. 1 soubor) <span class="req">*</span></label>
              <input type="file" name="soubory" multiple />
            </div>
            <label class="checkbox-row">
              <input type="checkbox" id="chk-verified" name="soubory_zkontrolovany" value="true" />
              Soubory zkontrolovány (textury, rozlišení, správnost šablony)
            </label>
            <button type="submit" class="btn btn-success">Dokončit export a předat k odeslání</button>
          </form>
        </div>`;
    }

    // MANAŽER: Odeslání finálních souborů (UC-08 / FR-22)
    if (role === "MANAZER" && o.stav === "K_ODESLANI") {
      actionPanel = `
        <div class="card">
          <div class="card-header"><h2>Odeslání finálních souborů zákazníkovi (UC-08 · FR-22)</h2></div>
          <div class="btn-row">
            <button class="btn btn-success" id="btn-deliver">Odeslat finální soubory zákazníkovi</button>
            <input type="text" id="ret-exp-note" placeholder="Poznámka k chybě v souborech..." style="max-width:280px;" />
            <button class="btn btn-outline" id="btn-return-export">Vrátit k exportu</button>
          </div>
        </div>`;
    }

    // MANAŽER / MAJITEL: Ruční potvrzení platby (UC-07 E2)
    const unpaidInvoice = o.faktury.find((f) => f.stav === "VYSTAVENA" || f.stav === "PO_SPLATNOSTI");
    if ((role === "MANAZER" || role === "MAJITEL") && unpaidInvoice) {
      actionPanel += `
        <div class="card">
          <div class="card-header"><h2>Neuhrazená faktura č. ${esc(unpaidInvoice.cislo)} (${esc(unpaidInvoice.castkaText)})</h2></div>
          <p class="muted">Splatnost: ${fmtDate(unpaidInvoice.splatnost)} · Typ: ${esc(unpaidInvoice.typ)} · Stav: <strong>${esc(unpaidInvoice.stav)}</strong></p>
          <div class="btn-row">
            ${unpaidInvoice.platebniOdkaz ? `<a href="${esc(unpaidInvoice.platebniOdkaz)}" class="btn btn-sm btn-outline" id="open-inv-pay">Otevřít platební odkaz</a>` : ""}
            <input type="text" id="manual-pay-note" placeholder="Poznámka k ručnímu potvrzení (např. výpis z banky)..." style="max-width:300px;" />
            <button class="btn btn-sm btn-dark" id="btn-manual-pay">Ručně potvrdit úhradu</button>
          </div>
        </div>`;
    }

    body.innerHTML = `
      <div class="mb-1">
        <button class="btn btn-sm btn-outline" id="btn-back-orders">← Zpět na přehled</button>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h1>Zakázka <span class="mono">${esc(o.cislo)}</span></h1>
            <div class="muted">Přijato: ${fmtDateTime(o.prijato)} · Ve stavu: ${o.dnuVStavu} dnů · Validačních průchodů: ${o.pocetValidaci} · Bezplatné revize: ${o.pocetBezplatnychRevizi}/${o.limitBezplatnychRevizi}</div>
          </div>
          <div class="btn-row">
            ${renderBadge(o.stav)}
            ${role === "MAJITEL" && !o.zakaznik.anonymizovano ? `<button class="btn btn-sm btn-danger" id="btn-gdpr-anon">GDPR Anonymizovat zákazníka</button>` : ""}
          </div>
        </div>

        ${warnings.length ? `<div class="alert alert-warn">${warnings.map((w) => `⚠ <strong>${esc(w.pole)}:</strong> ${esc(w.popis)}`).join("<br/>")}</div>` : ""}
        ${latestErrors.length && o.stav === "CEKA_NA_DOPLNENI" ? `<div class="alert alert-danger"><strong>Chyby poslední validace:</strong><br/>${latestErrors.map((e) => `• ${esc(e.pole)}: ${esc(e.popis)}`).join("<br/>")}</div>` : ""}
        ${o.duvodUkonceni ? `<div class="alert alert-danger"><strong>Důvod ukončení:</strong> ${esc(o.duvodUkonceni)}${o.zduvodneniOdmitnuti ? ` — ${esc(o.zduvodneniOdmitnuti)}` : ""}</div>` : ""}

        <div class="grid-2">
          <div>
            <h3>Zákazník &amp; fakturace</h3>
            <p>
              <strong>Jméno / tým:</strong> ${esc(o.zakaznik.jmenoNazev)} ${o.zakaznik.anonymizovano ? `<span class="badge badge-neutral">Anonymizováno</span>` : ""}<br/>
              <strong>E-mail:</strong> ${esc(o.zakaznik.email)}<br/>
              <strong>Adresa:</strong> ${esc(o.zakaznik.adresa)}<br/>
              <strong>IČO:</strong> ${esc(o.zakaznik.ico || "—")}
            </p>
          </div>
          <div>
            <h3>Zadání (Brief) &amp; Triáž</h3>
            <p>
              <strong>Typ vozu:</strong> ${esc(o.typVozu)}<br/>
              <strong>Požadovaný / potvrzený termín:</strong> ${fmtDate(o.pozadovanyTermin)} / <strong>${fmtDate(o.potvrzenyTermin)}</strong><br/>
              <strong>Cena:</strong> ${esc(o.cenaText || "—")} · <strong>Designer:</strong> ${esc(o.designerJmeno || "—")}<br/>
              <strong>Rozsah:</strong> ${esc(o.rozsah || "—")}
            </p>
            <div class="swatches">
              ${(o.hexBarvy || []).map((h) => `<span class="swatch"><span class="swatch-dot" style="background:${esc(h)}"></span>${esc(h)}</span>`).join("")}
            </div>
          </div>
        </div>

        <div class="mt-1">
          <strong>Popis stylu:</strong>
          <div class="email-body">${esc(o.popisStylu)}</div>
        </div>
      </div>

      ${actionPanel}

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Přílohy (${o.prilohy.length})</h2></div>
          ${o.prilohy.length === 0 ? `<p class="muted">Žádné přílohy.</p>` : `
            <div class="table-wrap">
              <table>
                <thead><tr><th>Typ</th><th>Soubor</th><th>Formát</th><th></th></tr></thead>
                <tbody>
                  ${o.prilohy.map((p) => `
                    <tr>
                      <td><span class="badge badge-neutral">${esc(p.typ)}</span></td>
                      <td>${esc(p.nazevSouboru)} <span class="muted">(${fmtBytes(p.velikostB)})</span></td>
                      <td>${esc(p.format)} ${p.typ === "LOGO" ? (p.jeVektor ? "(vektor)" : "(rastr ⚠)") : ""}</td>
                      <td><a class="btn btn-sm btn-outline" href="${esc(p.downloadUrl)}" target="_blank">Stáhnout</a></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>`}
        </div>

        <div class="card">
          <div class="card-header"><h2>Kola schvalování &amp; připomínky (${o.kolaSchvalovani.length})</h2></div>
          ${o.kolaSchvalovani.length === 0 ? `<p class="muted">Zatím nebyl odeslán žádný náhled.</p>` : o.kolaSchvalovani.map((k) => `
            <div class="email-box">
              <strong>Kolo #${k.poradi}</strong> · Odesláno: ${fmtDateTime(k.odeslano)}
              ${k.rozhodnuti ? `<span class="badge ${k.rozhodnuti === "SCHVALENO" ? "badge-success" : "badge-warn"}">${esc(k.rozhodnuti)}</span>` : `<span class="badge badge-neutral">Čeká na odpověď</span>`}
              ${k.typRevize ? `<span class="badge badge-info">${esc(k.typRevize)}</span>` : ""}
              ${k.pripominky?.length ? `<ul style="margin:6px 0 0 18px;padding:0;">${k.pripominky.map((pt) => `<li>${esc(pt)}</li>`).join("")}</ul>` : ""}
            </div>`).join("")}
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Faktury &amp; platby</h2></div>
          ${o.faktury.length === 0 ? `<p class="muted">Zatím bez faktury.</p>` : `
            <div class="table-wrap">
              <table>
                <thead><tr><th>Číslo / VS</th><th>Typ</th><th>Částka</th><th>Splatnost</th><th>Stav</th></tr></thead>
                <tbody>
                  ${o.faktury.map((f) => `
                    <tr>
                      <td class="mono">${esc(f.cislo)}</td>
                      <td>${esc(f.typ)}</td>
                      <td><strong>${esc(f.castkaText)}</strong></td>
                      <td>${fmtDate(f.splatnost)}</td>
                      <td><span class="badge ${f.stav === "UHRAZENA" ? "badge-success" : f.stav === "ZRUSENA" ? "badge-danger" : "badge-warn"}">${esc(f.stav)}</span></td>
                    </tr>`).join("")}
                </tbody>
              </table>
            </div>`}
        </div>

        <div class="card">
          <div class="card-header"><h2>Auditní historie stavů (FR-24)</h2></div>
          <ul class="timeline">
            ${o.udalosti.map((u) => `
              <li>
                <strong>${u.zeStavu ? `${esc(u.zeStavu)} → ` : ""}${esc(u.doStavu)}</strong>
                <div class="muted">${fmtDateTime(u.cas)} · ${esc(u.puvodce)}</div>
                ${u.poznamka ? `<div>${esc(u.poznamka)}</div>` : ""}
              </li>`).join("")}
          </ul>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2>Odeslané zprávy zákazníkovi (${o.zpravy.length})</h2></div>
        ${o.zpravy.length === 0 ? `<p class="muted">Žádné zprávy.</p>` : o.zpravy.map((m) => `
          <div class="email-box">
            <div class="btn-row" style="justify-content:space-between;">
              <div><strong>${esc(m.predmet)}</strong> <span class="badge badge-neutral">${esc(m.typ)}</span></div>
              <span class="badge ${m.stav === "ODESLANO" ? "badge-success" : "badge-danger"}">${esc(m.stav)} (pokusy: ${m.pokusy})</span>
            </div>
            <div class="muted">Příjemce: ${esc(m.prijemce)} · ${fmtDateTime(m.vytvoreno)}</div>
            <div class="email-body">${esc(m.telo)}</div>
            ${m.odkaz ? `<a href="${esc(m.odkaz)}" class="btn btn-sm btn-outline customer-sim-link" data-link="${esc(m.odkaz)}">Otevřít zákaznický odkaz: ${esc(m.odkaz)}</a>` : ""}
          </div>`).join("")}
      </div>
    `;

    // Event handlers
    document.getElementById("btn-back-orders").onclick = () => {
      state.selectedOrderId = null;
      renderOrdersView();
    };

    body.querySelectorAll(".customer-sim-link").forEach((a) => {
      a.onclick = (e) => { e.preventDefault(); navigate(a.dataset.link); };
    });

    const openInvPay = document.getElementById("open-inv-pay");
    if (openInvPay) openInvPay.onclick = (e) => { e.preventDefault(); navigate(unpaidInvoice.platebniOdkaz); };

    const gdprBtn = document.getElementById("btn-gdpr-anon");
    if (gdprBtn) gdprBtn.onclick = async () => {
      if (!confirm("Opravdu chcete anonymizovat osobní údaje zákazníka (faktury zůstanou zachovány)?")) return;
      try {
        await api(`/api/customers/${o.zakaznik.id}/anonymize`, { method: "POST" });
        toast("Osobní údaje zákazníka byly anonymizovány (NFR-08).", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const acceptForm = document.getElementById("triage-accept-form");
    if (acceptForm) acceptForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/orders/${orderId}/triage/accept`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rozsah: document.getElementById("t-rozsah").value,
            potvrzenyTermin: document.getElementById("t-termin").value || null,
            kapacitaPoznamka: document.getElementById("t-kapacita").value,
            cena: document.getElementById("t-cena").value ? Number(document.getElementById("t-cena").value) : null,
            designerId: document.getElementById("t-designer").value || null
          })
        });
        toast("Zakázka přijata v triáži a přidělena designerovi.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const rejectForm = document.getElementById("triage-reject-form");
    if (rejectForm) rejectForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/orders/${orderId}/triage/reject`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ zduvodneni: document.getElementById("t-odmitnuti").value })
        });
        toast("Zakázka odmítnuta a zákazník byl informován.", "info");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const previewForm = document.getElementById("preview-upload-form");
    if (previewForm) previewForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/orders/${orderId}/preview`, { method: "POST", body: new FormData(e.target) });
        toast("Náhled nahrán a označen jako připravený k odeslání.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const noteForm = document.getElementById("designer-note-form");
    if (noteForm) noteForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/orders/${orderId}/note`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ poznamka: document.getElementById("d-note").value })
        });
        toast("Interní dotaz uložen.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const sendPrevBtn = document.getElementById("btn-send-preview");
    if (sendPrevBtn) sendPrevBtn.onclick = async () => {
      try {
        await api(`/api/orders/${orderId}/preview/send`, { method: "POST" });
        toast("Náhled a odkaz na zpětnou vazbu byly odeslány zákazníkovi.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const retPrevBtn = document.getElementById("btn-return-preview");
    if (retPrevBtn) retPrevBtn.onclick = async () => {
      try {
        await api(`/api/orders/${orderId}/preview/return`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ poznamka: document.getElementById("ret-prev-note").value })
        });
        toast("Náhled vrácen designerovi.", "info");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const paidRevForm = document.getElementById("paid-rev-form");
    if (paidRevForm) paidRevForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/api/orders/${orderId}/paid-revision/offer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cena: document.getElementById("pr-cena").value ? Number(document.getElementById("pr-cena").value) : null })
        });
        toast("Nabídka placené revize odeslána zákazníkovi.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const exportForm = document.getElementById("final-export-form");
    if (exportForm) exportForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      fd.set("soubory_zkontrolovany", document.getElementById("chk-verified").checked ? "true" : "false");
      try {
        await api(`/api/orders/${orderId}/final-export`, { method: "POST", body: fd });
        toast("Finální soubory nahrány a zkontrolovány.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const deliverBtn = document.getElementById("btn-deliver");
    if (deliverBtn) deliverBtn.onclick = async () => {
      try {
        await api(`/api/orders/${orderId}/deliver`, { method: "POST" });
        toast("Finální soubory odeslány zákazníkovi. Zakázka je DOKONČENA!", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const retExpBtn = document.getElementById("btn-return-export");
    if (retExpBtn) retExpBtn.onclick = async () => {
      try {
        await api(`/api/orders/${orderId}/final-export/return`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ poznamka: document.getElementById("ret-exp-note").value })
        });
        toast("Zakázka vrácena k exportu.", "info");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };

    const manualPayBtn = document.getElementById("btn-manual-pay");
    if (manualPayBtn && unpaidInvoice) manualPayBtn.onclick = async () => {
      try {
        await api(`/api/invoices/${unpaidInvoice.id}/confirm-payment`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ poznamka: document.getElementById("manual-pay-note").value })
        });
        toast("Platba byla ručně potvrzena.", "success");
        renderOrderDetail(orderId);
      } catch (err) { toast(err.message, "error"); }
    };
  }

  async function renderUnmatchedPayments() {
    const body = document.getElementById("portal-body");
    const data = await api("/api/payments/unmatched");
    body.innerHTML = `
      <div class="card">
        <div class="card-header"><h2>Nespárované platby (FR-18 / UC-07 E1)</h2></div>
        ${data.nesparovane.length === 0 ? `<div class="alert alert-success">Žádné nespárované platby k řešení.</div>` : `
          <div class="table-wrap">
            <table>
              <thead><tr><th>Externí ID</th><th>VS</th><th>Částka</th><th>Důvod</th><th>Přiřadit k faktuře</th></tr></thead>
              <tbody>
                ${data.nesparovane.map((p) => `
                  <tr>
                    <td class="mono">${esc(p.externiId)}</td>
                    <td class="mono">${esc(p.vs || "—")}</td>
                    <td><strong>${esc(p.castkaText)}</strong></td>
                    <td>${esc(p.poznamka)}</td>
                    <td>
                      ${data.neuhrazeneFaktury.length === 0 ? `<span class="muted">Žádné neuhrazené faktury</span>` : `
                        <div class="btn-row">
                          <select class="assign-inv-sel" data-pid="${p.id}" style="width:auto;">
                            ${data.neuhrazeneFaktury.map((f) => `<option value="${f.id}">${esc(f.cislo)} (${esc(f.zakazkaCislo)}, ${esc(f.castkaText)})</option>`).join("")}
                          </select>
                          <button class="btn btn-sm btn-primary btn-assign-pay" data-pid="${p.id}">Přiřadit</button>
                        </div>`}
                    </td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>`}
      </div>`;

    body.querySelectorAll(".btn-assign-pay").forEach((b) => {
      b.onclick = async () => {
        const pid = b.dataset.pid;
        const invId = body.querySelector(`.assign-inv-sel[data-pid="${pid}"]`).value;
        try {
          await api(`/api/invoices/${invId}/confirm-payment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ nesparovanaPlatbaId: pid, poznamka: "Ručně přiřazeno z přehledu nespárovaných plateb" })
          });
          toast("Platba přiřazena k faktuře.", "success");
          renderUnmatchedPayments();
        } catch (err) { toast(err.message, "error"); }
      };
    });
  }

  async function renderMetricsView() {
    const body = document.getElementById("portal-body");
    const today = new Date().toISOString().slice(0, 10);
    const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

    const load = async (od, ddo) => {
      const m = await api(`/api/metrics?od=${encodeURIComponent(od)}&do=${encodeURIComponent(ddo)}`);
      const fmtVal = (v, suffix = "") => (v === null || v === undefined ? "Nedostatek dat" : `${v}${suffix}`);

      body.innerHTML = `
        <div class="card">
          <div class="card-header">
            <div>
              <h2>Report metrik TO-BE (UC-09 · FR-25)</h2>
              <div class="muted">Zakázek v období: ${m.celkemZakazek} (Dokončeno: ${m.dokoncenychZakazek}, Odmítnuto: ${m.odmitnutychZakazek}, Zrušeno: ${m.zrusenychZakazek})</div>
            </div>
            <div class="btn-row">
              <input type="date" id="m-od" value="${esc(od)}" style="width:auto;" />
              <input type="date" id="m-do" value="${esc(ddo)}" style="width:auto;" />
              <button class="btn btn-sm btn-primary" id="btn-m-load">Zobrazit</button>
            </div>
          </div>

          <div class="grid-4">
            <div class="kpi-card">
              <div class="kpi-label">Poptávky kompletní při prvním podání</div>
              <div class="kpi-value">${fmtVal(m.poptavkyKompletniNapoprvePct, " %")}</div>
              <div class="kpi-target">Cíl TO-BE: ${esc(m.cilKompletniNapoprve)}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Průměrný počet kol schvalování</div>
              <div class="kpi-value">${fmtVal(m.prumernyPocetKolSchvalovani)}</div>
              <div class="kpi-target">Cíl TO-BE: ${esc(m.cilPocetKol)}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Průměrná průběžná doba (NOVA → DOKONČENA)</div>
              <div class="kpi-value">${fmtVal(m.prumernaPrubeznaDobaDni, " dní")}</div>
              <div class="kpi-target">Cíl TO-BE: ${esc(m.cilPrubeznaDoba)}</div>
            </div>
            <div class="kpi-card">
              <div class="kpi-label">Platby uhrazené > 3 dny po splatnosti</div>
              <div class="kpi-value">${fmtVal(m.podilPlatebPozdejiNez3DnyPct, " %")}</div>
              <div class="kpi-target">Cíl TO-BE: ${esc(m.cilPozdniPlatby)}</div>
            </div>
          </div>
        </div>`;

      document.getElementById("btn-m-load").onclick = () => {
        load(document.getElementById("m-od").value, document.getElementById("m-do").value);
      };
    };

    await load(monthAgo, today);
  }

  async function renderSettingsView() {
    const body = document.getElementById("portal-body");
    const data = await api("/api/settings");
    const labels = {
      LIMIT_REVIZI: "Limit bezplatných revizí (výchozí 2)",
      SPLATNOST_DNI: "Splatnost základní faktury ve dnech (výchozí 7)",
      LHUTA_PO_UPOMINCE_DNI: "Dodatečná lhůta po upomínce ve dnech (výchozí 3)",
      LHUTA_DOPLATEK_DNI: "Lhůta pro úhradu doplatku ve dnech (výchozí 7)",
      SABLONA_VYZVA_DOPLNENI: "Šablona e-mailu: Výzva k doplnění",
      SABLONA_FAKTURA: "Šablona e-mailu: Faktura",
      SABLONA_UPOMINKA: "Šablona e-mailu: Upomínka",
      SABLONA_ZRUSENI: "Šablona e-mailu: Oznámení o zrušení"
    };

    body.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Konfigurace pravidel procesu (FR-27 / NFR-14)</h2>
            <div class="muted">${data.readOnly ? "Režim jen pro čtení (role Majitel)." : "Změna lhůt platí pouze pro nově spuštěné lhůty bez nasazení nové verze."}</div>
          </div>
        </div>
        <form id="settings-form">
          ${data.items.map((item) => {
            const isLong = item.klic.startsWith("SABLONA_");
            return `
              <div class="form-group">
                <label>${esc(labels[item.klic] || item.klic)} <span class="muted mono">(${esc(item.klic)})</span></label>
                ${isLong
                  ? `<textarea name="${esc(item.klic)}" ${data.readOnly ? "disabled" : ""}>${esc(item.hodnota)}</textarea>`
                  : `<input type="number" name="${esc(item.klic)}" value="${esc(item.hodnota)}" ${data.readOnly ? "disabled" : ""} />`}
              </div>`;
          }).join("")}
          ${data.readOnly ? "" : `<button type="submit" class="btn btn-primary">Uložit nastavení</button>`}
        </form>
      </div>`;

    if (!data.readOnly) {
      document.getElementById("settings-form").onsubmit = async (e) => {
        e.preventDefault();
        const updates = {};
        new FormData(e.target).forEach((v, k) => { updates[k] = String(v); });
        try {
          await api("/api/settings", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(updates)
          });
          toast("Nastavení pravidel bylo uloženo.", "success");
        } catch (err) { toast(err.message, "error"); }
      };
    }
  }

  async function renderUsersView() {
    const body = document.getElementById("portal-body");
    const users = await api("/api/users");

    body.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h2>Interní uživatelé</h2></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Jméno</th><th>E-mail</th><th>Role</th><th>Stav</th><th></th></tr></thead>
              <tbody>
                ${users.map((u) => `
                  <tr>
                    <td>${esc(u.jmeno)}</td>
                    <td>${esc(u.email)}</td>
                    <td><span class="badge badge-info">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
                    <td>${u.aktivni ? `<span class="badge badge-success">Aktivní</span>` : `<span class="badge badge-danger">Neaktivní</span>`}</td>
                    <td><button class="btn btn-sm btn-outline toggle-user" data-id="${u.id}">${u.aktivni ? "Deaktivovat" : "Aktivovat"}</button></td>
                  </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h2>Nový uživatel</h2></div>
          <form id="new-user-form">
            <div class="form-group"><label>Jméno</label><input type="text" id="nu-jmeno" required /></div>
            <div class="form-group"><label>E-mail</label><input type="email" id="nu-email" required /></div>
            <div class="form-group"><label>Heslo (min. 6 znaků)</label><input type="password" id="nu-heslo" required /></div>
            <div class="form-group">
              <label>Role</label>
              <select id="nu-role">
                <option value="MANAZER">Manažer</option>
                <option value="DESIGNER">Grafický designer</option>
                <option value="MAJITEL">Majitel</option>
                <option value="SPRAVCE">Správce systému</option>
              </select>
            </div>
            <button type="submit" class="btn btn-primary">Vytvořit uživatele</button>
          </form>
        </div>
      </div>`;

    body.querySelectorAll(".toggle-user").forEach((b) => {
      b.onclick = async () => {
        try {
          await api(`/api/users/${b.dataset.id}/toggle`, { method: "PATCH" });
          toast("Stav uživatele změněn.", "success");
          renderUsersView();
        } catch (err) { toast(err.message, "error"); }
      };
    });

    document.getElementById("new-user-form").onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api("/api/users", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jmeno: document.getElementById("nu-jmeno").value,
            email: document.getElementById("nu-email").value,
            heslo: document.getElementById("nu-heslo").value,
            role: document.getElementById("nu-role").value
          })
        });
        toast("Uživatel vytvořen.", "success");
        renderUsersView();
      } catch (err) { toast(err.message, "error"); }
    };
  }

  // ============================================================
  // 4) PROTOTYPOVÝ SIMULÁTOR (IF-01, IF-02, IF-04)
  // ============================================================
  async function renderSimulator() {
    const app = document.getElementById("app");
    const sim = await api("/api/simulator/state");

    app.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h1>Simulátor externích služeb a času (IF-01 / IF-02 / IF-04)</h1>
            <div class="muted">Předpoklad P-01: umožňuje v prototypu Ú6 přímo testovat e-maily, platební webhooky, výpadky (NFR-09) a lhůty P7D/P3D (AC-51).</div>
          </div>
          <button class="btn btn-sm btn-danger" id="btn-reset-db">Resetovat demo databázi</button>
        </div>

        <div class="grid-3">
          <div class="kpi-card">
            <div class="kpi-label">Virtuální hodiny (IF-04)</div>
            <div style="font-weight:700;margin:6px 0;">${fmtDateTime(sim.virtualNow)}</div>
            <div class="btn-row">
              <button class="btn btn-sm btn-dark adv-clock" data-d="1" data-h="0">+1 den</button>
              <button class="btn btn-sm btn-dark adv-clock" data-d="3" data-h="1">+3 dny 1 h</button>
              <button class="btn btn-sm btn-primary adv-clock" data-d="7" data-h="1">+7 dní 1 h</button>
              <button class="btn btn-sm btn-outline" id="btn-reset-clock">Reset času</button>
            </div>
          </div>

          <div class="kpi-card">
            <div class="kpi-label">Simulace výpadků (NFR-09 / AUT-03)</div>
            <label class="checkbox-row">
              <input type="checkbox" id="chk-email-outage" ${sim.emailOutage ? "checked" : ""} /> Výpadek e-mailové služby (IF-01)
            </label>
            <label class="checkbox-row">
              <input type="checkbox" id="chk-pay-outage" ${sim.paymentOutage ? "checked" : ""} /> Výpadek platební brány (IF-02)
            </label>
          </div>

          <div class="kpi-card">
            <div class="kpi-label">Odeslat testovací platební webhook (IF-02)</div>
            <div class="form-group mt-1">
              <input type="text" id="wh-vs" placeholder="VS (číslo faktury)" value="${esc(sim.invoices[0]?.cislo || "")}" />
            </div>
            <div class="form-group">
              <input type="number" id="wh-castka" placeholder="Částka CZK" value="${esc(sim.invoices[0]?.castka || 2500)}" />
            </div>
            <label class="checkbox-row" style="margin:4px 0 8px;">
              <input type="checkbox" id="wh-bad-sig" /> Neplatný HMAC podpis (test HTTP 401)
            </label>
            <button class="btn btn-sm btn-success" id="btn-send-wh">Odeslat webhook</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2>Testovací e-mailová schránka – IF-01 (${sim.emails.length})</h2>
          <button class="btn btn-sm btn-outline" id="btn-sim-refresh">Obnovit</button>
        </div>
        ${sim.emails.length === 0 ? `<div class="alert alert-info">Zatím nebyly odeslány žádné e-maily.</div>` : sim.emails.map((m) => `
          <div class="email-box">
            <div class="btn-row" style="justify-content:space-between;">
              <div>
                <strong>${esc(m.predmet)}</strong>
                <span class="badge badge-neutral">${esc(m.typ)}</span>
                ${m.zakazkaCislo ? `<span class="badge badge-info mono">${esc(m.zakazkaCislo)}</span>` : ""}
              </div>
              <span class="badge ${m.stav === "ODESLANO" ? "badge-success" : "badge-danger"}">${esc(m.stav)} (pokusy: ${m.pokusy})</span>
            </div>
            <div class="muted">Komu: ${esc(m.prijemce)} · ${fmtDateTime(m.vytvoreno)}</div>
            <div class="email-body">${esc(m.telo)}</div>
            ${m.posledniChyba ? `<div class="field-error mb-1">${esc(m.posledniChyba)}</div>` : ""}
            ${m.odkaz ? `<a href="${esc(m.odkaz)}" class="btn btn-sm btn-primary sim-open-link" data-link="${esc(m.odkaz)}">Otevřít odkaz z e-mailu (${esc(m.odkaz)})</a>` : ""}
          </div>`).join("")}
      </div>
    `;

    app.querySelectorAll(".adv-clock").forEach((b) => {
      b.onclick = async () => {
        const res = await api("/api/simulator/clock/advance", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ days: Number(b.dataset.d), hours: Number(b.dataset.h) })
        });
        toast(`Čas posunut; spuštěno ${res.timerActions} akcí časovače.`, "info");
        renderSimulator();
      };
    });

    document.getElementById("btn-reset-clock").onclick = async () => {
      await api("/api/simulator/clock/reset", { method: "POST" });
      toast("Virtuální hodiny resetovány.", "info");
      renderSimulator();
    };

    document.getElementById("chk-email-outage").onchange = async (e) => {
      await api("/api/simulator/outage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailOutage: e.target.checked })
      });
      toast(`Výpadek IF-01: ${e.target.checked ? "ZAPNUT" : "VYPNUT"}`, "info");
    };

    document.getElementById("chk-pay-outage").onchange = async (e) => {
      await api("/api/simulator/outage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentOutage: e.target.checked })
      });
      toast(`Výpadek IF-02: ${e.target.checked ? "ZAPNUT" : "VYPNUT"}`, "info");
    };

    document.getElementById("btn-send-wh").onclick = async () => {
      try {
        const res = await api("/api/simulator/webhook-test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vs: document.getElementById("wh-vs").value,
            castka: Number(document.getElementById("wh-castka").value),
            invalidSignature: document.getElementById("wh-bad-sig").checked
          })
        });
        toast(`Webhook zpracován: ${res.stav} (${res.poznamka})`, "success");
        renderSimulator();
      } catch (err) {
        toast(err.message, "error");
      }
    };

    document.getElementById("btn-reset-db").onclick = async () => {
      if (!confirm("Smazat všechna testovací data a obnovit výchozí stav?")) return;
      await api("/api/simulator/reset-db", { method: "POST" });
      state.selectedOrderId = null;
      toast("Databáze obnovena do výchozího stavu.", "success");
      renderSimulator();
    };

    document.getElementById("btn-sim-refresh").onclick = () => renderSimulator();
    app.querySelectorAll(".sim-open-link").forEach((a) => {
      a.onclick = (e) => { e.preventDefault(); navigate(a.dataset.link); };
    });
  }

  // ============================================================
  // INIT
  // ============================================================
  document.querySelectorAll("[data-nav]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const target = el.dataset.nav;
      if (target === "inquiry") navigate("/");
      else if (target === "portal") navigate("/portal");
      else if (target === "simulator") navigate("/simulator");
    });
  });

  window.addEventListener("popstate", () => renderRoute());
  window.addEventListener("hashchange", () => { if (state.staticMode) renderRoute(); });

  (async () => {
    await detectRuntimeMode();
    await refreshAuth();
    await renderRoute();
  })();
})();
