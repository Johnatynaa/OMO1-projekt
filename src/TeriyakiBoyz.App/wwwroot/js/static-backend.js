/*
 * Klientský backendový adaptér pro statický hosting na GitHub Pages.
 * Při běhu pod ASP.NET Core (dotnet run) zůstává neaktivní a veškeré požadavky
 * jdou na reálné C# API. Na GitHub Pages (bez serveru) plně emuluje všech
 * 12 entit, 17 stavů, 4 role, RBAC, upload/stažení souborů (DataURL),
 * simulátor e-mailů (IF-01), platební brány (IF-02) i virtuálního času (IF-04) v localStorage.
 */
window.StaticBackend = (() => {
  const STORAGE_KEY = "tb_omo1_u6_static_db_v1";
  const SESSION_KEY = "tb_omo1_u6_static_session_v1";
  const ALLOWED_FORMATS = new Set(["SVG", "AI", "EPS", "PDF", "PNG", "JPG", "JPEG"]);
  const PREVIEW_FORMATS = new Set(["PNG", "JPG", "JPEG"]);
  const VECTOR_FORMATS = new Set(["SVG", "AI", "EPS", "PDF"]);
  const MAX_FILE_SIZE = 25 * 1024 * 1024;
  const MAX_ORDER_SIZE = 100 * 1024 * 1024;
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const ICO_RE = /^\d{8}$/;

  const TERMINAL_STATES = new Set(["DOKONCENA", "ODMITNUTA", "ZRUSENA"]);

  function uuid() {
    if (crypto?.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function randomToken() {
    const arr = new Uint8Array(32);
    crypto.getRandomValues(arr);
    let bin = "";
    arr.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function formatCzk(amount) {
    const fixed = Number(amount || 0).toFixed(2);
    const [intPart, decPart] = fixed.split(".");
    const spaced = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    return `${spaced},${decPart} Kč`;
  }

  function createSeedState() {
    const nowIso = new Date().toISOString();
    const spravceId = "10000000-0000-0000-0000-000000000004";
    return {
      offsetMs: 0,
      emailOutage: false,
      paymentOutage: false,
      posledniCisloZakazky: 0,
      posledniCisloFaktury: 0,
      zakaznici: [],
      zakazky: [],
      prilohy: [],
      chybyKontroly: [],
      kolaSchvalovani: [],
      nabidkyRevizi: [],
      faktury: [],
      platby: [],
      zpravy: [],
      udalosti: [],
      uzivatele: [
        { id: "10000000-0000-0000-0000-000000000001", jmeno: "Marek Bulíček (Manažer)", email: "manazer@teriyakiboyz.cz", hesloHash: "STATIC_HASH$manazer123", role: "MANAZER", aktivni: true },
        { id: "10000000-0000-0000-0000-000000000002", jmeno: "Jakub Plecháč (Designer)", email: "designer@teriyakiboyz.cz", hesloHash: "STATIC_HASH$designer123", role: "DESIGNER", aktivni: true },
        { id: "10000000-0000-0000-0000-000000000005", jmeno: "Petra Nováková (Designer)", email: "designer2@teriyakiboyz.cz", hesloHash: "STATIC_HASH$designer123", role: "DESIGNER", aktivni: true },
        { id: "10000000-0000-0000-0000-000000000003", jmeno: "Tomáš Dvořák (Majitel)", email: "majitel@teriyakiboyz.cz", hesloHash: "STATIC_HASH$majitel123", role: "MAJITEL", aktivni: true },
        { id: spravceId, jmeno: "Admin Systému (Správce)", email: "spravce@teriyakiboyz.cz", hesloHash: "STATIC_HASH$spravce123", role: "SPRAVCE", aktivni: true }
      ],
      nastaveni: [
        { klic: "LIMIT_REVIZI", hodnota: "2", zmenil: spravceId, zmeneno: nowIso },
        { klic: "SPLATNOST_DNI", hodnota: "7", zmenil: spravceId, zmeneno: nowIso },
        { klic: "LHUTA_PO_UPOMINCE_DNI", hodnota: "3", zmenil: spravceId, zmeneno: nowIso },
        { klic: "LHUTA_DOPLATEK_DNI", hodnota: "7", zmenil: spravceId, zmeneno: nowIso },
        { klic: "SABLONA_VYZVA_DOPLNENI", hodnota: "Dobrý den, v poptávce {CISLO} chybí nebo jsou chybně vyplněny následující údaje:\n{CHYBY}\nDoplňte je prosím přes odkaz: {ODKAZ}", zmenil: spravceId, zmeneno: nowIso },
        { klic: "SABLONA_FAKTURA", hodnota: "Dobrý den, Váš návrh pro zakázku {CISLO} byl schválen. Vystavili jsme fakturu č. {VS} na částku {CASTKA} se splatností do {SPLATNOST}. Platební odkaz: {ODKAZ}", zmenil: spravceId, zmeneno: nowIso },
        { klic: "SABLONA_UPOMINKA", hodnota: "Dobrý den, faktura č. {VS} k zakázce {CISLO} na částku {CASTKA} je po splatnosti. Uhradit ji můžete v dodatečné lhůtě {LHUTA} dnů přes odkaz: {ODKAZ}", zmenil: spravceId, zmeneno: nowIso },
        { klic: "SABLONA_ZRUSENI", hodnota: "Dobrý den, zakázka {CISLO} byla zrušena z důvodu: {DUVOD}.", zmenil: spravceId, zmeneno: nowIso }
      ]
    };
  }

  function loadDb() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.uzivatele) && parsed.uzivatele.length > 0) return parsed;
      }
    } catch { /* ignore */ }
    const seed = createSeedState();
    saveDb(seed);
    return seed;
  }

  function saveDb(db) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch {
      throw makeError(400, "Úložiště prohlížeče (localStorage) je plné – nahrajte menší soubory nebo resetujte demo databázi v Simulátoru.");
    }
  }

  function makeError(status, message) {
    const err = new Error(message);
    err.status = status;
    err.data = { error: message };
    return err;
  }

  function nowDate(db) {
    return new Date(Date.now() + (db.offsetMs || 0));
  }

  function todayStr(db) {
    return nowDate(db).toISOString().slice(0, 10);
  }

  function getSettingInt(db, key, fallback) {
    const item = db.nastaveni.find((n) => n.klic === key);
    const parsed = parseInt(item?.hodnota, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  function getSettingStr(db, key, fallback) {
    return db.nastaveni.find((n) => n.klic === key)?.hodnota ?? fallback;
  }

  function getCurrentUser(db) {
    const uid = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY);
    if (!uid) return null;
    return db.uzivatele.find((u) => u.id === uid && u.aktivni) || null;
  }

  function requireRole(db, roles) {
    const user = getCurrentUser(db);
    if (!user) throw makeError(401, "Pro tuto akci je nutné přihlášení.");
    if (roles && roles.length > 0 && !roles.includes(user.role)) {
      throw makeError(403, "Nemáte oprávnění provést tuto akci.");
    }
    return user;
  }

  function normalizeFormat(fileName) {
    const dot = fileName.lastIndexOf(".");
    const ext = dot >= 0 ? fileName.slice(dot + 1).toUpperCase() : "";
    return ext === "JPEG" ? "JPG" : ext;
  }

  function validateFile(file, previewOnly) {
    const fmt = normalizeFormat(file.name);
    if (previewOnly) {
      if (!PREVIEW_FORMATS.has(fmt)) return `Soubor „${file.name}“ musí být obrázek ve formátu PNG nebo JPG.`;
    } else {
      if (!ALLOWED_FORMATS.has(fmt)) return `Soubor „${file.name}“ má nepovolený formát (.${fmt}). Povolené formáty: SVG, AI, EPS, PDF, PNG, JPG.`;
    }
    if (file.size <= 0) return `Soubor „${file.name}“ je prázdný.`;
    if (file.size > MAX_FILE_SIZE) return `Soubor „${file.name}“ překračuje limit 25 MB.`;
    return null;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(makeError(400, `Nepodařilo se načíst soubor ${file.name}.`));
      r.readAsDataURL(file);
    });
  }

  async function saveFiles(files, zakazkaId, typ, nahral, nowIso, previewOnly = false) {
    const out = [];
    for (const f of files) {
      if (!f || !f.name) continue;
      const err = validateFile(f, previewOnly);
      if (err) throw makeError(400, err);
      const dataUrl = await fileToDataUrl(f);
      const fmt = normalizeFormat(f.name);
      out.push({
        id: uuid(),
        zakazkaId,
        koloId: null,
        typ,
        nazevSouboru: f.name,
        format: fmt,
        velikostB: f.size,
        jeVektor: VECTOR_FORMATS.has(fmt),
        dataUrl,
        nahral,
        nahrano: nowIso
      });
    }
    return out;
  }

  function sendEmail(db, zakazkaId, typ, prijemce, predmet, telo, odkaz = null) {
    const nowIso = nowDate(db).toISOString();
    const msg = {
      id: uuid(),
      zakazkaId,
      typ,
      prijemce,
      predmet,
      telo,
      odkaz,
      vytvoreno: nowIso,
      odeslano: null,
      pokusy: 0,
      stav: "CEKA",
      posledniChyba: null
    };
    if (!prijemce || !prijemce.includes("@")) {
      msg.pokusy = 4;
      msg.stav = "CHYBA";
      msg.posledniChyba = "Neplatná e-mailová adresa příjemce.";
    } else if (db.emailOutage) {
      msg.pokusy = 4;
      msg.stav = "CHYBA";
      msg.posledniChyba = "Simulovaný výpadek e-mailové služby IF-01 (vyčerpány 3 opakované pokusy: +1 min, +5 min, +15 min).";
    } else {
      msg.pokusy = 1;
      msg.stav = "ODESLANO";
      msg.odeslano = nowIso;
    }
    db.zpravy.push(msg);
    return msg;
  }

  function transition(db, zakazka, target, puvodce, poznamka = null) {
    const from = zakazka.stav;
    const nowIso = nowDate(db).toISOString();
    zakazka.stav = target;
    if (TERMINAL_STATES.has(target) && !zakazka.ukonceno) zakazka.ukonceno = nowIso;
    db.udalosti.push({
      id: uuid(),
      zakazkaId: zakazka.id,
      zeStavu: from,
      doStavu: target,
      cas: nowIso,
      puvodce,
      poznamka
    });
  }

  function runValidation(db, zakazka, zakaznik) {
    zakazka.pocetValidaci++;
    const pass = zakazka.pocetValidaci;
    const errors = [];
    const warnings = [];
    const addErr = (pole, popis) => errors.push({ id: uuid(), zakazkaId: zakazka.id, pruchod: pass, pole, zavaznost: "CHYBA", popis });
    const addWarn = (pole, popis) => warnings.push({ id: uuid(), zakazkaId: zakazka.id, pruchod: pass, pole, zavaznost: "UPOZORNENI", popis });

    if (!zakaznik.jmenoNazev?.trim()) addErr("Jméno / název týmu", "Pole Jméno / název týmu je povinné.");
    if (!zakaznik.email?.trim() || !EMAIL_RE.test(zakaznik.email.trim())) addErr("E-mail", "Zadejte platnou e-mailovou adresu.");
    if (!zakaznik.adresa?.trim()) addErr("Fakturační adresa", "Pole Fakturační adresa je povinné.");
    if (zakaznik.ico && !ICO_RE.test(zakaznik.ico)) addErr("IČO", "IČO musí obsahovat přesně 8 číslic.");
    if (!zakazka.typVozu?.trim()) addErr("Typ vozu", "Pole Typ vozu je povinné.");

    if (!zakazka.hexBarvy || zakazka.hexBarvy.length < 1 || zakazka.hexBarvy.length > 10) {
      addErr("HEX barvy", "Zadejte 1 až 10 HEX barev ve formátu #RRGGBB.");
    } else {
      const bad = zakazka.hexBarvy.filter((h) => !HEX_RE.test(h));
      if (bad.length) addErr("HEX barvy", `Neplatný formát HEX barvy (${bad.join(", ")}). Očekávaný formát je #RRGGBB.`);
    }

    if (!zakazka.popisStylu?.trim()) addErr("Popis stylu", "Pole Popis stylu je povinné.");
    const today = todayStr(db);
    if (!zakazka.pozadovanyTermin || zakazka.pozadovanyTermin <= today) {
      addErr("Požadovaný termín", "Požadovaný termín musí být pozdější než dnešní datum.");
    }

    const prilohy = db.prilohy.filter((p) => p.zakazkaId === zakazka.id);
    const loga = prilohy.filter((p) => p.typ === "LOGO");
    const refs = prilohy.filter((p) => p.typ === "REFERENCE");

    if (loga.length < 1) addErr("Loga", "Přiložte alespoň 1 soubor s logem.");
    else if (loga.some((l) => !l.jeVektor)) addWarn("Loga", "Logo není ve vektorovém formátu");

    if (refs.length < 1) addErr("Vizuální reference", "Přiložte alespoň 1 vizuální referenci.");

    db.chybyKontroly.push(...errors, ...warnings);

    if (errors.length === 0) {
      transition(db, zakazka, "K_TRIAZI", "SYSTEM", `Automatická kontrola #${pass}: VALIDNÍ`);
    } else {
      transition(db, zakazka, "CEKA_NA_DOPLNENI", "SYSTEM", `Automatická kontrola #${pass}: NEVALIDNÍ (${errors.length} chyb)`);
      const link = `/doplneni/${zakazka.token}`;
      const bullets = errors.map((e) => `- ${e.pole}: ${e.popis}`).join("\n");
      const tpl = getSettingStr(db, "SABLONA_VYZVA_DOPLNENI", "Dobrý den, v poptávce {CISLO} chybí údaje:\n{CHYBY}\nOdkaz: {ODKAZ}");
      const body = tpl.replace("{CISLO}", zakazka.cislo).replace("{CHYBY}", bullets).replace("{ODKAZ}", link);
      sendEmail(db, zakazka.id, "VYZVA_K_DOPLNENI", zakaznik.email, `Výzva k doplnění poptávky ${zakazka.cislo}`, body, link);
    }
  }

  function issueInvoice(db, zakazka, typ, castka, nabidkaId = null) {
    const now = nowDate(db);
    const splatnostDni = typ === "DOPLATKOVA" ? getSettingInt(db, "LHUTA_DOPLATEK_DNI", 7) : getSettingInt(db, "SPLATNOST_DNI", 7);
    const lhutaPoUpomince = getSettingInt(db, "LHUTA_PO_UPOMINCE_DNI", 3);
    const zakaznik = db.zakaznici.find((c) => c.id === zakazka.zakaznikId);

    db.posledniCisloFaktury++;
    const cislo = `${now.getUTCFullYear()}${String(db.posledniCisloFaktury).padStart(4, "0")}`;
    const dueDate = new Date(now.getTime() + splatnostDni * 86400000);
    const platebniOdkaz = db.paymentOutage ? null : `/platba/${cislo}`;

    const faktura = {
      id: uuid(),
      zakazkaId: zakazka.id,
      nabidkaId,
      cislo,
      typ,
      castka: Math.round(Number(castka) * 100) / 100,
      vystaveno: now.toISOString().slice(0, 10),
      splatnost: dueDate.toISOString().slice(0, 10),
      vystavenoUtc: now.toISOString(),
      splatnostUtc: dueDate.toISOString(),
      platebniOdkaz,
      stav: "VYSTAVENA",
      upominkaOdeslana: null,
      uhrazeno: null,
      odberatelJmeno: zakaznik.jmenoNazev,
      odberatelAdresa: zakaznik.adresa,
      odberatelIco: zakaznik.ico,
      odberatelEmail: zakaznik.email,
      lhutaPoUpominceDni: lhutaPoUpomince
    };
    db.faktury.push(faktura);

    const odkazText = platebniOdkaz || `Bankovní převod: č. ú. 123456789/0800, VS ${cislo}`;
    if (typ === "ZAKLADNI") {
      transition(db, zakazka, "CEKA_NA_PLATBU", "SYSTEM", `Návrh schválen; vystavena faktura č. ${cislo} (${formatCzk(faktura.castka)}, splatnost +${splatnostDni} dní)`);
      const tpl = getSettingStr(db, "SABLONA_FAKTURA", "Vystavena faktura {VS} na {CASTKA}, splatnost {SPLATNOST}, odkaz: {ODKAZ}");
      const body = tpl
        .replace("{CISLO}", zakazka.cislo)
        .replace("{VS}", cislo)
        .replace("{CASTKA}", formatCzk(faktura.castka))
        .replace("{SPLATNOST}", faktura.splatnost.split("-").reverse().join("."))
        .replace("{ODKAZ}", odkazText);
      sendEmail(db, zakazka.id, "FAKTURA", zakaznik.email, `Faktura č. ${cislo} k zakázce ${zakazka.cislo}`, body, platebniOdkaz);
    } else {
      transition(db, zakazka, "CEKA_NA_DOPLATEK", "SYSTEM", `Placená revize odsouhlasena; vystavena doplatková faktura č. ${cislo} (${formatCzk(faktura.castka)}, splatnost +${splatnostDni} dní)`);
      sendEmail(
        db,
        zakazka.id,
        "DOPLATKOVA_FAKTURA",
        zakaznik.email,
        `Doplatková faktura č. ${cislo} k zakázce ${zakazka.cislo}`,
        `Dobrý den ${zakaznik.jmenoNazev},\n\nvystavili jsme doplatkovou fakturu č. ${cislo} na částku ${formatCzk(faktura.castka)} se splatností do ${faktura.splatnost.split("-").reverse().join(".")}.\nPlatební odkaz: ${odkazText}`,
        platebniOdkaz
      );
    }
    return faktura;
  }

  function cancelOrder(db, zakazka, duvod, puvodce, poznamka) {
    if (TERMINAL_STATES.has(zakazka.stav)) return;
    db.faktury
      .filter((f) => f.zakazkaId === zakazka.id && (f.stav === "VYSTAVENA" || f.stav === "PO_SPLATNOSTI"))
      .forEach((f) => (f.stav = "ZRUSENA"));
    zakazka.duvodUkonceni = duvod;
    transition(db, zakazka, "ZRUSENA", puvodce, poznamka);

    const duvodMap = {
      NESOUHLAS_S_PLACENOU_REVIZI: "nesouhlas s nabídkou placené revize",
      NEUHRAZEN_DOPLATEK: "neuhrazení doplatkové faktury ve lhůtě",
      NEUHRAZENO_PO_UPOMINCE: "neuhrazení faktury ani v dodatečné lhůtě po upomínce"
    };
    const zakaznik = db.zakaznici.find((c) => c.id === zakazka.zakaznikId);
    const tpl = getSettingStr(db, "SABLONA_ZRUSENI", "Dobrý den, zakázka {CISLO} byla zrušena z důvodu: {DUVOD}.");
    const body = tpl.replace("{CISLO}", zakazka.cislo).replace("{DUVOD}", duvodMap[duvod] || "zrušení zakázky");
    sendEmail(db, zakazka.id, "OZNAMENI_O_ZRUSENI", zakaznik.email, `Oznámení o zrušení zakázky ${zakazka.cislo}`, body);
  }

  function applyInvoicePaid(db, faktura, puvodce, poznamka) {
    faktura.stav = "UHRAZENA";
    faktura.uhrazeno = nowDate(db).toISOString();
    const zakazka = db.zakazky.find((z) => z.id === faktura.zakazkaId);
    if (faktura.typ === "ZAKLADNI" && (zakazka.stav === "CEKA_NA_PLATBU" || zakazka.stav === "PO_UPOMINCE")) {
      transition(db, zakazka, "K_EXPORTU", puvodce, poznamka);
    } else if (faktura.typ === "DOPLATKOVA" && zakazka.stav === "CEKA_NA_DOPLATEK") {
      const latestKolo = db.kolaSchvalovani.filter((k) => k.zakazkaId === zakazka.id).sort((a, b) => b.poradi - a.poradi)[0];
      if (latestKolo) latestKolo.typRevize = "PLACENA";
      zakazka.zpracovanaRevize = true;
      transition(db, zakazka, "V_REVIZI", puvodce, `Doplatek uhrazen – placená revize (${poznamka})`);
    }
  }

  function processPayment(db, externiId, vs, castka, mena = "CZK", zdroj = "BRANA") {
    const extId = externiId?.trim() || `EXT-${uuid().slice(0, 16)}`;
    const existing = db.platby.find((p) => p.externiId === extId);
    if (existing) return existing;

    const faktura = vs ? db.faktury.find((f) => f.cislo === String(vs).trim()) : null;
    const numAmt = Math.round(Number(castka) * 100) / 100;
    const canMatch = faktura && (faktura.stav === "VYSTAVENA" || faktura.stav === "PO_SPLATNOSTI") && numAmt >= faktura.castka && String(mena).toUpperCase() === "CZK";

    const platba = {
      id: uuid(),
      fakturaId: canMatch ? faktura.id : null,
      externiId: extId,
      vs: vs ? String(vs).trim() : null,
      castka: numAmt,
      mena: String(mena || "CZK").toUpperCase(),
      prijato: nowDate(db).toISOString(),
      stav: canMatch ? "SPAROVANA" : "NESPAROVANA",
      zdroj,
      poznamka: canMatch
        ? `Automaticky spárováno s fakturou ${faktura.cislo}`
        : !faktura
          ? "Neznámý variabilní symbol"
          : faktura.stav === "ZRUSENA"
            ? "Faktura je zrušena"
            : faktura.stav === "UHRAZENA"
              ? "Faktura je již uhrazena"
              : `Nižší částka (${formatCzk(numAmt)} < ${formatCzk(faktura.castka)})`
    };
    db.platby.push(platba);
    if (canMatch) applyInvoicePaid(db, faktura, "SYSTEM", `Platba ${platba.externiId} (${formatCzk(platba.castka)}) spárována`);
    return platba;
  }

  function evaluateTimers(db) {
    const now = nowDate(db).getTime();
    let actions = 0;

    for (const z of db.zakazky) {
      if (TERMINAL_STATES.has(z.stav)) continue;
      if (z.stav === "CEKA_NA_PLATBU") {
        const f = db.faktury.filter((i) => i.zakazkaId === z.id && i.typ === "ZAKLADNI" && i.stav === "VYSTAVENA").slice(-1)[0];
        if (f && now >= new Date(f.splatnostUtc).getTime()) {
          const c = db.zakaznici.find((x) => x.id === z.zakaznikId);
          const tpl = getSettingStr(db, "SABLONA_UPOMINKA", "Upomínka k faktuře {VS} ({CASTKA}), lhůta {LHUTA} dnů: {ODKAZ}");
          const body = tpl.replace("{CISLO}", z.cislo).replace("{VS}", f.cislo).replace("{CASTKA}", formatCzk(f.castka)).replace("{LHUTA}", String(f.lhutaPoUpominceDni)).replace("{ODKAZ}", f.platebniOdkaz || `VS ${f.cislo}`);
          const msg = sendEmail(db, z.id, "UPOMINKA", c.email, `Upomínka k faktuře č. ${f.cislo} (${z.cislo})`, body, f.platebniOdkaz);
          if (msg.stav === "ODESLANO") {
            f.stav = "PO_SPLATNOSTI";
            f.upominkaOdeslana = nowDate(db).toISOString();
            transition(db, z, "PO_UPOMINCE", "SYSTEM", `Splatnost faktury ${f.cislo} uplynula; odeslána upomínka (dodatečná lhůta ${f.lhutaPoUpominceDni} dny)`);
            actions++;
          }
        }
      } else if (z.stav === "PO_UPOMINCE") {
        const f = db.faktury.filter((i) => i.zakazkaId === z.id && i.typ === "ZAKLADNI" && i.stav === "PO_SPLATNOSTI").slice(-1)[0];
        if (f?.upominkaOdeslana && now >= new Date(f.upominkaOdeslana).getTime() + f.lhutaPoUpominceDni * 86400000) {
          cancelOrder(db, z, "NEUHRAZENO_PO_UPOMINCE", "SYSTEM", `Dodatečná lhůta (${f.lhutaPoUpominceDni} dny) po upomínce uplynula bez úhrady`);
          actions++;
        }
      } else if (z.stav === "CEKA_NA_DOPLATEK") {
        const f = db.faktury.filter((i) => i.zakazkaId === z.id && i.typ === "DOPLATKOVA" && i.stav === "VYSTAVENA").slice(-1)[0];
        if (f && now >= new Date(f.splatnostUtc).getTime()) {
          cancelOrder(db, z, "NEUHRAZEN_DOPLATEK", "SYSTEM", `Lhůta pro úhradu doplatkové faktury ${f.cislo} uplynula`);
          actions++;
        }
      }
    }
    return actions;
  }

  function mapOrderSummary(db, z) {
    const c = db.zakaznici.find((x) => x.id === z.zakaznikId);
    const des = z.designerId ? db.uzivatele.find((u) => u.id === z.designerId) : null;
    const evts = db.udalosti.filter((e) => e.zakazkaId === z.id).sort((a, b) => new Date(b.cas) - new Date(a.cas));
    const days = evts[0] ? Math.max(0, Math.floor((nowDate(db).getTime() - new Date(evts[0].cas).getTime()) / 86400000)) : 0;
    const warnings = db.chybyKontroly.filter((e) => e.zakazkaId === z.id && e.pruchod === z.pocetValidaci && e.zavaznost === "UPOZORNENI").map((e) => e.popis);
    const hasEmailErr = db.zpravy.some((m) => m.zakazkaId === z.id && m.stav === "CHYBA");
    return {
      id: z.id, cislo: z.cislo, stav: z.stav, zakaznikJmeno: c.jmenoNazev, zakaznikEmail: c.email,
      zakaznikId: c.id, zakaznikAnonymizovano: c.anonymizovano, typVozu: z.typVozu,
      pozadovanyTermin: z.pozadovanyTermin, potvrzenyTermin: z.potvrzenyTermin,
      cena: z.cena, cenaText: z.cena != null ? formatCzk(z.cena) : null,
      designerId: z.designerId, designerJmeno: des?.jmeno || null,
      pocetBezplatnychRevizi: z.pocetBezplatnychRevizi, pocetValidaci: z.pocetValidaci,
      dnuVStavu: days, prijato: z.prijato, ukonceno: z.ukonceno,
      duvodUkonceni: z.duvodUkonceni, upozorneni: warnings, chybaOdeslaniEmailu: hasEmailErr
    };
  }

  function parseHex(raw) {
    return String(raw || "").split(/[,;\n\r\s]+/).map((s) => s.trim()).filter(Boolean);
  }

  async function handle(urlStr, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const u = new URL(urlStr, "http://static.local");
    const path = u.pathname;
    const db = loadDb();

    const readJson = () => {
      if (!options.body) return {};
      return typeof options.body === "string" ? JSON.parse(options.body) : options.body;
    };

    // AUTH
    if (path === "/api/auth/me" && method === "GET") {
      const user = getCurrentUser(db);
      return user ? { authenticated: true, id: user.id, jmeno: user.jmeno, email: user.email, role: user.role } : { authenticated: false };
    }
    if (path === "/api/auth/login" && method === "POST") {
      const dto = readJson();
      const user = db.uzivatele.find((x) => x.aktivni && x.email.toLowerCase() === String(dto.email || "").trim().toLowerCase());
      if (!user || user.hesloHash !== `STATIC_HASH$${dto.password || ""}`) throw makeError(401, "Neplatný e-mail nebo heslo.");
      sessionStorage.setItem(SESSION_KEY, user.id);
      localStorage.setItem(SESSION_KEY, user.id);
      return { id: user.id, jmeno: user.jmeno, email: user.email, role: user.role };
    }
    if (path === "/api/auth/logout" && method === "POST") {
      sessionStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(SESSION_KEY);
      return { ok: true };
    }

    // PUBLIC INQUIRY (UC-01)
    if (path === "/api/public/inquiries" && method === "POST") {
      const fd = options.body;
      const logaFiles = fd.getAll("loga").filter((f) => f && f.name);
      const refFiles = fd.getAll("reference").filter((f) => f && f.name);
      const totalSize = [...logaFiles, ...refFiles].reduce((s, f) => s + (f.size || 0), 0);
      if (totalSize > MAX_ORDER_SIZE) throw makeError(400, "Celková velikost příloh překračuje limit 100 MB na poptávku.");

      const now = nowDate(db);
      const nowIso = now.toISOString();
      const zId = uuid();
      const savedLoga = await saveFiles(logaFiles, zId, "LOGO", "ZAKAZNIK", nowIso);
      const savedRefs = await saveFiles(refFiles, zId, "REFERENCE", "ZAKAZNIK", nowIso);

      db.posledniCisloZakazky++;
      const cislo = `ZK-${now.getUTCFullYear()}-${String(db.posledniCisloZakazky).padStart(4, "0")}`;
      const zakaznik = {
        id: uuid(),
        jmenoNazev: String(fd.get("jmeno_nazev") || "").trim(),
        email: String(fd.get("email") || "").trim(),
        adresa: String(fd.get("adresa") || "").trim(),
        ico: String(fd.get("ico") || "").trim() || null,
        vytvoreno: nowIso,
        anonymizovano: false
      };
      db.zakaznici.push(zakaznik);

      const zakazka = {
        id: zId, cislo, zakaznikId: zakaznik.id, stav: "NOVA",
        typVozu: String(fd.get("typ_vozu") || "").trim(),
        hexBarvy: parseHex(fd.get("hex_barvy")),
        popisStylu: String(fd.get("popis_stylu") || "").trim(),
        pozadovanyTermin: String(fd.get("pozadovany_termin") || "").trim() || null,
        rozsah: null, potvrzenyTermin: null, kapacitaPoznamka: null, cena: null, designerId: null,
        pocetBezplatnychRevizi: 0, pocetValidaci: 0, duvodUkonceni: null, zduvodneniOdmitnuti: null,
        token: randomToken(), prijato: nowIso, ukonceno: null, interniPoznamka: null, souboryZkontrolovany: false, zpracovanaRevize: false
      };
      db.zakazky.push(zakazka);
      db.prilohy.push(...savedLoga, ...savedRefs);
      db.udalosti.push({ id: uuid(), zakazkaId: zId, zeStavu: null, doStavu: "NOVA", cas: nowIso, puvodce: "ZAKAZNIK", poznamka: "Poptávka přijata z online formuláře (Start_Form)" });

      if (zakaznik.email) {
        sendEmail(db, zId, "POTVRZENI_PRIJETI", zakaznik.email, `Potvrzení přijetí poptávky ${cislo}`, `Dobrý den ${zakaznik.jmenoNazev},\n\npotvrzujeme přijetí Vaší poptávky č. ${cislo}.`);
      }
      runValidation(db, zakazka, zakaznik);
      saveDb(db);
      return { id: zakazka.id, cislo: zakazka.cislo, stav: zakazka.stav, token: zakazka.token, doplneniOdkaz: zakazka.stav === "CEKA_NA_DOPLNENI" ? `/doplneni/${zakazka.token}` : null };
    }

    // PUBLIC TOKEN VIEWS
    let m;
    if ((m = path.match(/^\/api\/public\/token\/([^/]+)$/)) && method === "GET") {
      const token = decodeURIComponent(m[1]);
      const z = db.zakazky.find((o) => o.token === token);
      if (!z) throw makeError(404, "Odkaz neexistuje nebo není platný.");
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      const errors = db.chybyKontroly.filter((e) => e.zakazkaId === z.id && e.pruchod === z.pocetValidaci && e.zavaznost === "CHYBA").map((e) => ({ pole: e.pole, popis: e.popis }));
      const latestKolo = db.kolaSchvalovani.filter((k) => k.zakazkaId === z.id).sort((a, b) => b.poradi - a.poradi)[0] || null;
      const nahledy = latestKolo ? db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "NAHLED" && p.koloId === latestKolo.id).map((p) => ({ id: p.id, nazevSouboru: p.nazevSouboru, url: p.dataUrl })) : [];
      const finalniSoubory = z.stav === "DOKONCENA" ? db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "FINALNI_SOUBOR").map((p) => ({ id: p.id, nazevSouboru: p.nazevSouboru, velikostB: p.velikostB, url: p.dataUrl })) : [];
      const nabidka = db.nabidkyRevizi.filter((n) => n.zakazkaId === z.id).slice(-1)[0] || null;
      const aktivniFaktura = db.faktury.filter((f) => f.zakazkaId === z.id && (f.stav === "VYSTAVENA" || f.stav === "PO_SPLATNOSTI")).slice(-1)[0] || null;

      return {
        cislo: z.cislo, stav: z.stav, duvodUkonceni: z.duvodUkonceni, zduvodneniOdmitnuti: z.zduvodneniOdmitnuti,
        pocetBezplatnychRevizi: z.pocetBezplatnychRevizi, limitBezplatnychRevizi: getSettingInt(db, "LIMIT_REVIZI", 2),
        formData: {
          jmenoNazev: c.jmenoNazev, email: c.email, adresa: c.adresa, ico: c.ico, typVozu: z.typVozu, hexBarvy: z.hexBarvy,
          popisStylu: z.popisStylu, pozadovanyTermin: z.pozadovanyTermin,
          pocetLog: db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "LOGO").length,
          pocetReferenci: db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "REFERENCE").length
        },
        chybyKontroly: errors,
        aktualniKolo: latestKolo ? { ...latestKolo, nahledy } : null,
        nabidkaRevize: nabidka ? { ...nabidka, cenaText: formatCzk(nabidka.cena) } : null,
        aktivniFaktura: aktivniFaktura ? { ...aktivniFaktura, castkaText: formatCzk(aktivniFaktura.castka) } : null,
        finalniSoubory
      };
    }

    if ((m = path.match(/^\/api\/public\/token\/([^/]+)\/supplement$/)) && method === "POST") {
      const token = decodeURIComponent(m[1]);
      const z = db.zakazky.find((o) => o.token === token);
      if (!z) throw makeError(404, "Neplatný odkaz zakázky.");
      if (z.stav !== "CEKA_NA_DOPLNENI") throw makeError(409, "Zakázka aktuálně nečeká na doplnění údajů.");
      const fd = options.body;
      const nowIso = nowDate(db).toISOString();
      const logaFiles = fd.getAll("loga").filter((f) => f && f.name);
      const refFiles = fd.getAll("reference").filter((f) => f && f.name);
      const savedLoga = await saveFiles(logaFiles, z.id, "LOGO", "ZAKAZNIK", nowIso);
      const savedRefs = await saveFiles(refFiles, z.id, "REFERENCE", "ZAKAZNIK", nowIso);

      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      c.jmenoNazev = String(fd.get("jmeno_nazev") || "").trim();
      c.email = String(fd.get("email") || "").trim();
      c.adresa = String(fd.get("adresa") || "").trim();
      c.ico = String(fd.get("ico") || "").trim() || null;
      z.typVozu = String(fd.get("typ_vozu") || "").trim();
      z.hexBarvy = parseHex(fd.get("hex_barvy"));
      z.popisStylu = String(fd.get("popis_stylu") || "").trim();
      z.pozadovanyTermin = String(fd.get("pozadovany_termin") || "").trim() || null;
      db.prilohy.push(...savedLoga, ...savedRefs);

      transition(db, z, "NOVA", "ZAKAZNIK", "Doplněné údaje přijaty (Receive_Supplement)");
      runValidation(db, z, c);
      saveDb(db);
      return { cislo: z.cislo, stav: z.stav, pocetValidaci: z.pocetValidaci };
    }

    if ((m = path.match(/^\/api\/public\/token\/([^/]+)\/feedback$/)) && method === "POST") {
      const token = decodeURIComponent(m[1]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.token === token);
      if (!z) throw makeError(404, "Neplatný odkaz zakázky.");
      const latestKolo = db.kolaSchvalovani.filter((k) => k.zakazkaId === z.id).sort((a, b) => b.poradi - a.poradi)[0];
      if (!latestKolo) throw makeError(409, "Pro tuto zakázku zatím nebyl odeslán žádný náhled.");
      if (latestKolo.rozhodnuti) throw makeError(409, "Zpětná vazba k tomuto kolu již byla odeslána");
      if (z.stav !== "CEKA_NA_ZPETNOU_VAZBU") throw makeError(409, "Zakázka aktuálně nečeká na zpětnou vazbu.");

      if (dto.rozhodnuti === "PRIPOMINKY") {
        const body = (dto.pripominky || []).map((s) => String(s).trim()).filter(Boolean);
        if (body.length < 1) throw makeError(400, "Při volbě „Mám připomínky“ vyplňte alespoň 1 bod změny.");
        latestKolo.rozhodnuti = "PRIPOMINKY";
        latestKolo.pripominky = body;
        latestKolo.odpovedPrijata = nowDate(db).toISOString();
        const limit = getSettingInt(db, "LIMIT_REVIZI", 2);
        if (z.pocetBezplatnychRevizi < limit) {
          z.pocetBezplatnychRevizi++;
          latestKolo.typRevize = "BEZPLATNA";
          z.zpracovanaRevize = true;
          transition(db, z, "V_REVIZI", "ZAKAZNIK", `Připomínky přijaty (${body.length} bodů) – bezplatná revize ${z.pocetBezplatnychRevizi}/${limit}`);
        } else {
          transition(db, z, "K_NABIDCE_PLACENE_REVIZE", "ZAKAZNIK", `Připomínky přijaty (${body.length} bodů) – limit bezplatných revizí (${limit}) vyčerpán`);
        }
      } else {
        latestKolo.rozhodnuti = "SCHVALENO";
        latestKolo.odpovedPrijata = nowDate(db).toISOString();
        issueInvoice(db, z, "ZAKLADNI", z.cena);
      }
      saveDb(db);
      return { cislo: z.cislo, stav: z.stav, pocetBezplatnychRevizi: z.pocetBezplatnychRevizi };
    }

    if ((m = path.match(/^\/api\/public\/token\/([^/]+)\/revision-decision$/)) && method === "POST") {
      const token = decodeURIComponent(m[1]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.token === token);
      if (!z) throw makeError(404, "Neplatný odkaz zakázky.");
      if (z.stav !== "CEKA_NA_ROZHODNUTI_O_REVIZI") throw makeError(409, "Zakázka aktuálně nečeká na rozhodnutí o placené revizi.");
      const nab = db.nabidkyRevizi.filter((n) => n.zakazkaId === z.id).slice(-1)[0];
      if (!nab || nab.rozhodnuti) throw makeError(409, "O této nabídce již bylo rozhodnuto.");
      nab.rozhodnuti = dto.rozhodnuti;
      nab.rozhodnuto = nowDate(db).toISOString();
      if (dto.rozhodnuti === "SOUHLAS") issueInvoice(db, z, "DOPLATKOVA", nab.cena, nab.id);
      else cancelOrder(db, z, "NESOUHLAS_S_PLACENOU_REVIZI", "ZAKAZNIK", "Zákazník nesouhlasil s placenou revizí");
      saveDb(db);
      return { cislo: z.cislo, stav: z.stav };
    }

    // PAYMENT PAGE
    if ((m = path.match(/^\/api\/public\/payment\/([^/]+)$/)) && method === "GET") {
      const f = db.faktury.find((i) => i.cislo === m[1]);
      if (!f) throw makeError(404, "Faktura nebyla nalezena.");
      const z = db.zakazky.find((o) => o.id === f.zakazkaId);
      return { vs: f.cislo, typ: f.typ, zakazkaCislo: z.cislo, castka: f.castka, castkaText: formatCzk(f.castka), vystaveno: f.vystaveno, splatnost: f.splatnost, stav: f.stav, odberatelJmeno: f.odberatelJmeno, odberatelAdresa: f.odberatelAdresa, odberatelIco: f.odberatelIco };
    }
    if ((m = path.match(/^\/api\/public\/payment\/([^/]+)\/pay$/)) && method === "POST") {
      const f = db.faktury.find((i) => i.cislo === m[1]);
      if (!f) throw makeError(404, "Faktura nebyla nalezena.");
      const dto = readJson();
      const platba = processPayment(db, `GW-${m[1]}-${uuid().slice(0, 8)}`, m[1], dto.castka ?? f.castka, "CZK", "BRANA");
      saveDb(db);
      return { platbaId: platba.id, stav: platba.stav, poznamka: platba.poznamka };
    }

    // DESIGNERS
    if (path === "/api/designers" && method === "GET") {
      requireRole(db, ["MANAZER", "MAJITEL", "SPRAVCE"]);
      return db.uzivatele.filter((x) => x.role === "DESIGNER" && x.aktivni).map((x) => ({ id: x.id, jmeno: x.jmeno, email: x.email }));
    }

    // ORDERS LIST & DETAIL
    if (path === "/api/orders" && method === "GET") {
      const user = requireRole(db, ["MANAZER", "DESIGNER", "MAJITEL"]);
      const stav = u.searchParams.get("stav");
      let list = db.zakazky.slice();
      if (user.role === "DESIGNER") list = list.filter((z) => z.designerId === user.id);
      if (stav) list = list.filter((z) => z.stav === stav);
      if (stav === "K_TRIAZI") list.sort((a, b) => String(a.pozadovanyTermin || "9999").localeCompare(String(b.pozadovanyTermin || "9999")));
      else list.sort((a, b) => new Date(b.prijato) - new Date(a.prijato));
      return list.map((z) => mapOrderSummary(db, z));
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)$/)) && method === "GET") {
      const user = requireRole(db, ["MANAZER", "DESIGNER", "MAJITEL"]);
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      if (user.role === "DESIGNER" && z.designerId !== user.id) throw makeError(403, "Nemáte přístup k této zakázce.");
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      const des = z.designerId ? db.uzivatele.find((x) => x.id === z.designerId) : null;
      const uMap = Object.fromEntries(db.uzivatele.map((x) => [x.id, `${x.jmeno} (${x.role})`]));
      const faktury = db.faktury.filter((f) => f.zakazkaId === z.id).map((f) => ({ ...f, castkaText: formatCzk(f.castka) }));
      const fIds = new Set(faktury.map((f) => f.id));
      const evts = db.udalosti.filter((e) => e.zakazkaId === z.id).sort((a, b) => new Date(a.cas) - new Date(b.cas));
      const lastEvt = evts[evts.length - 1];
      return {
        ...z,
        cenaText: z.cena != null ? formatCzk(z.cena) : null,
        designerJmeno: des?.jmeno || null,
        limitBezplatnychRevizi: getSettingInt(db, "LIMIT_REVIZI", 2),
        dnuVStavu: lastEvt ? Math.max(0, Math.floor((nowDate(db).getTime() - new Date(lastEvt.cas).getTime()) / 86400000)) : 0,
        zakaznik: c,
        prilohy: db.prilohy.filter((p) => p.zakazkaId === z.id).map((p) => ({ ...p, downloadUrl: p.dataUrl })),
        chybyKontroly: db.chybyKontroly.filter((e) => e.zakazkaId === z.id),
        kolaSchvalovani: db.kolaSchvalovani.filter((k) => k.zakazkaId === z.id).sort((a, b) => a.poradi - b.poradi),
        nabidkyRevizi: db.nabidkyRevizi.filter((n) => n.zakazkaId === z.id).map((n) => ({ ...n, cenaText: formatCzk(n.cena) })),
        faktury,
        platby: db.platby.filter((p) => p.fakturaId && fIds.has(p.fakturaId)).map((p) => ({ ...p, castkaText: formatCzk(p.castka) })),
        zpravy: db.zpravy.filter((msg) => msg.zakazkaId === z.id).slice().reverse(),
        udalosti: evts.map((e) => ({ ...e, puvodce: uMap[e.puvodce] || e.puvodce }))
      };
    }

    // TRIAGE
    if ((m = path.match(/^\/api\/orders\/([^/]+)\/triage\/accept$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      if (z.stav !== "K_TRIAZI") throw makeError(409, "Triáž lze provést pouze u zakázky ve stavu K_TRIAZI.");
      if (!dto.rozsah?.trim()) throw makeError(400, "Zadejte rozsah zakázky.");
      if (!dto.potvrzenyTermin) throw makeError(400, "Zadejte potvrzený termín.");
      if (!dto.cena || Number(dto.cena) <= 0) throw makeError(400, "Zadejte platnou cenu zakázky v CZK (> 0).");
      if (!dto.designerId || !db.uzivatele.some((x) => x.id === dto.designerId && x.role === "DESIGNER" && x.aktivni)) throw makeError(400, "Vyberte aktivního grafického designera.");
      z.rozsah = dto.rozsah.trim();
      z.potvrzenyTermin = dto.potvrzenyTermin;
      z.kapacitaPoznamka = dto.kapacitaPoznamka?.trim() || null;
      z.cena = Math.round(Number(dto.cena) * 100) / 100;
      z.designerId = dto.designerId;
      transition(db, z, "V_NAVRHU", user.id, `Triáž přijata (cena ${formatCzk(z.cena)})`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/triage\/reject$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      if (z.stav !== "K_TRIAZI") throw makeError(409, "Odmítnout v triáži lze pouze zakázku ve stavu K_TRIAZI.");
      const txt = String(dto.zduvodneni || "").trim();
      if (txt.length < 20) throw makeError(400, "Zdůvodnění odmítnutí musí mít alespoň 20 znaků.");
      z.zduvodneniOdmitnuti = txt;
      z.duvodUkonceni = "ODMITNUTI";
      transition(db, z, "ODMITNUTA", user.id, `Odmítnuto v triáži: ${txt}`);
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      sendEmail(db, z.id, "ODMITNUTI", c.email, `Odmítnutí zakázky ${z.cislo}`, `Dobrý den ${c.jmenoNazev},\n\nbohužel nemůžeme přijmout zakázku ${z.cislo}.\n\nZdůvodnění:\n${txt}`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    // PREVIEW & REVISION
    if ((m = path.match(/^\/api\/orders\/([^/]+)\/preview$/)) && method === "POST") {
      const user = requireRole(db, ["DESIGNER"]);
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      if (z.designerId !== user.id) throw makeError(403, "Zakázka není přidělena tomuto designerovi.");
      if (z.stav !== "V_NAVRHU" && z.stav !== "V_REVIZI") throw makeError(409, "Náhled lze nahrát pouze ve stavu V_NAVRHU nebo V_REVIZI.");
      const files = options.body.getAll("nahledy").filter((f) => f && f.name);
      const saved = await saveFiles(files, z.id, "NAHLED", user.id, nowDate(db).toISOString(), true);
      db.prilohy.push(...saved);
      const pending = db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "NAHLED" && !p.koloId);
      if (pending.length < 1) throw makeError(400, "Nahrajte alespoň 1 obrázek 3D náhledu (PNG/JPG).");
      z.interniPoznamka = null;
      transition(db, z, "NAHLED_K_ODESLANI", user.id, `Nahrán náhled (${pending.length} souborů), připraveno k odeslání`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/preview\/return$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z || z.stav !== "NAHLED_K_ODESLANI") throw makeError(409, "Vrátit náhled lze jen ve stavu NAHLED_K_ODESLANI.");
      z.interniPoznamka = dto.poznamka?.trim() || "Vráceno manažerem k úpravě.";
      transition(db, z, z.zpracovanaRevize ? "V_REVIZI" : "V_NAVRHU", user.id, `Náhled vrácen designerovi: ${z.interniPoznamka}`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/preview\/send$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z || z.stav !== "NAHLED_K_ODESLANI") throw makeError(409, "Odeslat náhled lze pouze ve stavu NAHLED_K_ODESLANI.");
      const pending = db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "NAHLED" && !p.koloId);
      if (pending.length < 1) throw makeError(400, "K zakázce chybí nahraný náhled.");
      const nextPoradi = db.kolaSchvalovani.filter((k) => k.zakazkaId === z.id).reduce((mx, k) => Math.max(mx, k.poradi), 0) + 1;
      const kolo = { id: uuid(), zakazkaId: z.id, poradi: nextPoradi, odeslano: nowDate(db).toISOString(), rozhodnuti: null, pripominky: [], odpovedPrijata: null, typRevize: null };
      db.kolaSchvalovani.push(kolo);
      pending.forEach((p) => (p.koloId = kolo.id));
      transition(db, z, "CEKA_NA_ZPETNOU_VAZBU", user.id, `Odeslán náhled – Kolo schvalování #${nextPoradi}`);
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      const link = `/zpetna-vazba/${z.token}`;
      sendEmail(db, z.id, "NAHLED", c.email, `3D náhled návrhu k zakázce ${z.cislo} (kolo #${nextPoradi})`, `Dobrý den ${c.jmenoNazev},\n\nposíláme 3D náhled (kolo #${nextPoradi}). Odešlete zpětnou vazbu přes odkaz:\n${link}`, link);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/note$/)) && method === "POST") {
      const user = requireRole(db, ["DESIGNER", "MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      z.interniPoznamka = `${user.jmeno}: ${String(dto.poznamka || "").trim()}`;
      saveDb(db);
      return { ok: true };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/paid-revision\/offer$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z || z.stav !== "K_NABIDCE_PLACENE_REVIZE") throw makeError(409, "Nabídku placené revize lze odeslat pouze ve stavu K_NABIDCE_PLACENE_REVIZE.");
      if (!dto.cena || Number(dto.cena) <= 0) throw makeError(400, "Zadejte cenu placené revize větší než 0 CZK.");
      const latestKolo = db.kolaSchvalovani.filter((k) => k.zakazkaId === z.id).sort((a, b) => b.poradi - a.poradi)[0];
      const nab = { id: uuid(), zakazkaId: z.id, koloId: latestKolo.id, cena: Math.round(Number(dto.cena) * 100) / 100, odeslano: nowDate(db).toISOString(), rozhodnuti: null, rozhodnuto: null };
      db.nabidkyRevizi.push(nab);
      transition(db, z, "CEKA_NA_ROZHODNUTI_O_REVIZI", user.id, `Odeslána nabídka placené revize za ${formatCzk(nab.cena)}`);
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      const link = `/rozhodnuti-revize/${z.token}`;
      sendEmail(db, z.id, "NABIDKA_REVIZE", c.email, `Nabídka placené revize k zakázce ${z.cislo}`, `Nabízíme placenou revizi za ${formatCzk(nab.cena)}. Rozhodněte přes odkaz:\n${link}`, link);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    // FINAL EXPORT & DELIVER
    if ((m = path.match(/^\/api\/orders\/([^/]+)\/final-export$/)) && method === "POST") {
      const user = requireRole(db, ["DESIGNER"]);
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z) throw makeError(404, "Zakázka nenalezena.");
      if (z.designerId !== user.id) throw makeError(403, "Zakázka není přidělena tomuto designerovi.");
      if (z.stav !== "K_EXPORTU") throw makeError(409, "Export finálních souborů je dostupný až po potvrzení platby (stav K_EXPORTU).");
      const files = options.body.getAll("soubory").filter((f) => f && f.name);
      const saved = await saveFiles(files, z.id, "FINALNI_SOUBOR", user.id, nowDate(db).toISOString(), false);
      db.prilohy.push(...saved);
      const allFinal = db.prilohy.filter((p) => p.zakazkaId === z.id && p.typ === "FINALNI_SOUBOR");
      if (allFinal.length < 1) throw makeError(400, "Nahrajte alespoň 1 finální soubor.");
      if (String(options.body.get("soubory_zkontrolovany")) !== "true") throw makeError(400, "Před dokončením exportu zaškrtněte potvrzení „Soubory zkontrolovány“.");
      z.souboryZkontrolovany = true;
      z.interniPoznamka = null;
      transition(db, z, "K_ODESLANI", user.id, `Finální soubory (${allFinal.length}) nahrány a zkontrolovány`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/final-export\/return$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const dto = readJson();
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z || z.stav !== "K_ODESLANI") throw makeError(409, "Vrátit finální soubory lze jen ve stavu K_ODESLANI.");
      z.souboryZkontrolovany = false;
      z.interniPoznamka = dto.poznamka?.trim() || "Nalezena chyba ve finálních souborech.";
      transition(db, z, "K_EXPORTU", user.id, `Finální soubory vráceny designerovi: ${z.interniPoznamka}`);
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    if ((m = path.match(/^\/api\/orders\/([^/]+)\/deliver$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER"]);
      const z = db.zakazky.find((o) => o.id === m[1]);
      if (!z || z.stav !== "K_ODESLANI") throw makeError(409, "Odeslat finální soubory lze pouze ve stavu K_ODESLANI.");
      const c = db.zakaznici.find((k) => k.id === z.zakaznikId);
      const link = `/stazeni/${z.token}`;
      const msg = sendEmail(db, z.id, "FINALNI_SOUBORY", c.email, `Finální soubory k zakázce ${z.cislo}`, `Dobrý den ${c.jmenoNazev},\n\nfinální soubory ke stažení najdete zde:\n${link}`, link);
      if (msg.stav !== "ODESLANO") {
        saveDb(db);
        throw makeError(502, "Nepodařilo se odeslat e-mail s finálními soubory (IF-01 výpadek). Zakázka zůstává ve stavu K_ODESLANI.");
      }
      transition(db, z, "DOKONCENA", user.id, "Finální soubory odeslány zákazníkovi (End_Success)");
      saveDb(db);
      return { id: z.id, stav: z.stav };
    }

    // PAYMENTS, METRICS, GDPR, SETTINGS, USERS
    if (path === "/api/payments/unmatched" && method === "GET") {
      requireRole(db, ["MANAZER", "MAJITEL"]);
      return {
        nesparovane: db.platby.filter((p) => p.stav === "NESPAROVANA").slice().reverse().map((p) => ({ ...p, castkaText: formatCzk(p.castka) })),
        neuhrazeneFaktury: db.faktury.filter((f) => f.stav === "VYSTAVENA" || f.stav === "PO_SPLATNOSTI").map((f) => ({ ...f, zakazkaCislo: db.zakazky.find((o) => o.id === f.zakazkaId)?.cislo, castkaText: formatCzk(f.castka) }))
      };
    }

    if ((m = path.match(/^\/api\/invoices\/([^/]+)\/confirm-payment$/)) && method === "POST") {
      const user = requireRole(db, ["MANAZER", "MAJITEL"]);
      const dto = readJson();
      const f = db.faktury.find((i) => i.id === m[1]);
      if (!f) throw makeError(404, "Faktura nenalezena.");
      if (f.stav !== "VYSTAVENA" && f.stav !== "PO_SPLATNOSTI") throw makeError(409, "Faktura není v neuhrazeném stavu.");
      const note = dto.poznamka?.trim() || "Ruční potvrzení platby.";
      let platba;
      if (dto.nesparovanaPlatbaId) {
        platba = db.platby.find((p) => p.id === dto.nesparovanaPlatbaId && p.stav === "NESPAROVANA");
        if (!platba) throw makeError(404, "Nespárovaná platba nenalezena.");
        platba.fakturaId = f.id;
        platba.stav = "RUCNE_POTVRZENA";
        platba.poznamka = `${platba.poznamka} | Ručně přiřadil ${user.jmeno}: ${note}`;
      } else {
        platba = { id: uuid(), fakturaId: f.id, externiId: `MANUAL-${uuid().slice(0, 12)}`, vs: f.cislo, castka: f.castka, mena: "CZK", prijato: nowDate(db).toISOString(), stav: "RUCNE_POTVRZENA", zdroj: "RUCNE", poznamka: `Ručně potvrdil ${user.jmeno}: ${note}` };
        db.platby.push(platba);
      }
      applyInvoicePaid(db, f, user.id, `Ručně potvrzena platba faktury ${f.cislo}: ${note}`);
      saveDb(db);
      return { id: platba.id, stav: platba.stav };
    }

    if (path === "/api/metrics" && method === "GET") {
      requireRole(db, ["MANAZER", "MAJITEL"]);
      const od = u.searchParams.get("od") || new Date(nowDate(db).getTime() - 30 * 86400000).toISOString().slice(0, 10);
      const ddo = u.searchParams.get("do") || todayStr(db);
      const startMs = new Date(`${od}T00:00:00Z`).getTime();
      const endMs = new Date(`${ddo}T23:59:59Z`).getTime();
      const orders = db.zakazky.filter((z) => { const t = new Date(z.prijato).getTime(); return t >= startMs && t <= endMs; });
      const oIds = new Set(orders.map((o) => o.id));
      const validated = orders.filter((o) => o.pocetValidaci >= 1);
      const firstPass = validated.length ? Math.round((validated.filter((o) => !db.chybyKontroly.some((c) => c.zakazkaId === o.id && c.pruchod === 1 && c.zavaznost === "CHYBA")).length / validated.length) * 1000) / 10 : null;
      const rounds = orders.map((o) => db.kolaSchvalovani.filter((k) => k.zakazkaId === o.id).length).filter((c) => c > 0);
      const avgRounds = rounds.length ? Math.round((rounds.reduce((a, b) => a + b, 0) / rounds.length) * 100) / 100 : null;
      const completed = orders.filter((o) => o.stav === "DOKONCENA" && o.ukonceno);
      const avgLead = completed.length ? Math.round((completed.reduce((s, o) => s + (new Date(o.ukonceno) - new Date(o.prijato)) / 86400000, 0) / completed.length) * 100) / 100 : null;
      const paid = db.faktury.filter((f) => oIds.has(f.zakazkaId) && f.typ === "ZAKLADNI" && f.stav === "UHRAZENA" && f.uhrazeno);
      const latePct = paid.length ? Math.round((paid.filter((f) => new Date(f.uhrazeno).getTime() > new Date(f.splatnostUtc).getTime() + 3 * 86400000).length / paid.length) * 1000) / 10 : null;

      return {
        obdobiOd: od, obdobiDo: ddo, celkemZakazek: orders.length, dokoncenychZakazek: completed.length,
        odmitnutychZakazek: orders.filter((o) => o.stav === "ODMITNUTA").length,
        zrusenychZakazek: orders.filter((o) => o.stav === "ZRUSENA").length,
        poptavkyKompletniNapoprvePct: firstPass, cilKompletniNapoprve: "≥ 90 %",
        prumernyPocetKolSchvalovani: avgRounds, cilPocetKol: "≤ 1,5",
        prumernaPrubeznaDobaDni: avgLead, cilPrubeznaDoba: "cca 9 dní",
        podilPlatebPozdejiNez3DnyPct: latePct, cilPozdniPlatby: "< 5 %"
      };
    }

    if ((m = path.match(/^\/api\/customers\/([^/]+)\/anonymize$/)) && method === "POST") {
      const user = requireRole(db, ["MAJITEL"]);
      const c = db.zakaznici.find((x) => x.id === m[1]);
      if (!c) throw makeError(404, "Zákazník nenalezen.");
      c.jmenoNazev = "ANONYMIZOVÁNO";
      c.email = "anonymizovano@gdpr.local";
      c.adresa = "ANONYMIZOVÁNO";
      c.ico = null;
      c.anonymizovano = true;
      const zIds = new Set(db.zakazky.filter((z) => z.zakaznikId === c.id).map((z) => z.id));
      db.zpravy.filter((msg) => zIds.has(msg.zakazkaId)).forEach((msg) => (msg.prijemce = "anonymizovano@gdpr.local"));
      for (const z of db.zakazky.filter((o) => zIds.has(o.id))) {
        db.udalosti.push({ id: uuid(), zakazkaId: z.id, zeStavu: z.stav, doStavu: z.stav, cas: nowDate(db).toISOString(), puvodce: user.id, poznamka: "Provedena GDPR anonymizace osobních údajů zákazníka (faktury zachovány)." });
      }
      saveDb(db);
      return { id: c.id, anonymizovano: true };
    }

    if (path === "/api/settings" && method === "GET") {
      const user = requireRole(db, ["SPRAVCE", "MAJITEL"]);
      return { readOnly: user.role !== "SPRAVCE", items: db.nastaveni };
    }
    if (path === "/api/settings" && method === "PUT") {
      const user = requireRole(db, ["SPRAVCE"]);
      const updates = readJson();
      const numKeys = new Set(["LIMIT_REVIZI", "SPLATNOST_DNI", "LHUTA_PO_UPOMINCE_DNI", "LHUTA_DOPLATEK_DNI"]);
      for (const [k, v] of Object.entries(updates)) {
        if (numKeys.has(k)) {
          const n = parseInt(v, 10);
          if (!Number.isFinite(n) || n < 1 || n > 365) throw makeError(400, `Nastavení ${k} musí být celé číslo 1 až 365.`);
        }
        const item = db.nastaveni.find((x) => x.klic === k);
        if (item) { item.hodnota = String(v); item.zmenil = user.id; item.zmeneno = nowDate(db).toISOString(); }
      }
      saveDb(db);
      return { ok: true };
    }

    if (path === "/api/users" && method === "GET") {
      requireRole(db, ["SPRAVCE", "MAJITEL"]);
      return db.uzivatele.map(({ id, jmeno, email, role, aktivni }) => ({ id, jmeno, email, role, aktivni }));
    }
    if (path === "/api/users" && method === "POST") {
      requireRole(db, ["SPRAVCE"]);
      const dto = readJson();
      if (!dto.jmeno?.trim() || !dto.email?.trim() || !dto.heslo || dto.heslo.length < 6) throw makeError(400, "Vyplňte jméno, e-mail a heslo (min. 6 znaků).");
      if (db.uzivatele.some((x) => x.email.toLowerCase() === dto.email.trim().toLowerCase())) throw makeError(409, "Uživatel s tímto e-mailem již existuje.");
      const nu = { id: uuid(), jmeno: dto.jmeno.trim(), email: dto.email.trim(), hesloHash: `STATIC_HASH$${dto.heslo}`, role: dto.role, aktivni: true };
      db.uzivatele.push(nu);
      saveDb(db);
      return { id: nu.id, jmeno: nu.jmeno, email: nu.email, role: nu.role, aktivni: nu.aktivni };
    }
    if ((m = path.match(/^\/api\/users\/([^/]+)\/toggle$/)) && method === "PATCH") {
      const actor = requireRole(db, ["SPRAVCE"]);
      if (actor.id === m[1]) throw makeError(400, "Nelze deaktivovat vlastní účet.");
      const target = db.uzivatele.find((x) => x.id === m[1]);
      if (!target) throw makeError(404, "Uživatel nenalezen.");
      target.aktivni = !target.aktivni;
      saveDb(db);
      return { aktivni: target.aktivni };
    }

    // SIMULATOR
    if (path === "/api/simulator/state" && method === "GET") {
      return {
        virtualNow: nowDate(db).toISOString(),
        offsetHours: Math.round(((db.offsetMs || 0) / 3600000) * 100) / 100,
        emailOutage: !!db.emailOutage,
        paymentOutage: !!db.paymentOutage,
        emails: db.zpravy.slice().reverse().slice(0, 60).map((msg) => ({ ...msg, zakazkaCislo: db.zakazky.find((o) => o.id === msg.zakazkaId)?.cislo })),
        invoices: db.faktury.slice().reverse().slice(0, 30).map((f) => ({ ...f, zakazkaCislo: db.zakazky.find((o) => o.id === f.zakazkaId)?.cislo, castkaText: formatCzk(f.castka) }))
      };
    }
    if (path === "/api/simulator/clock/advance" && method === "POST") {
      const dto = readJson();
      db.offsetMs = (db.offsetMs || 0) + ((Number(dto.days) || 0) * 86400000) + ((Number(dto.hours) || 0) * 3600000);
      const timerActions = evaluateTimers(db);
      saveDb(db);
      return { virtualNow: nowDate(db).toISOString(), offsetHours: Math.round((db.offsetMs / 3600000) * 100) / 100, timerActions };
    }
    if (path === "/api/simulator/clock/reset" && method === "POST") {
      db.offsetMs = 0;
      saveDb(db);
      return { virtualNow: nowDate(db).toISOString(), offsetHours: 0 };
    }
    if (path === "/api/simulator/timers/run" && method === "POST") {
      const timerActions = evaluateTimers(db);
      saveDb(db);
      return { timerActions };
    }
    if (path === "/api/simulator/outage" && method === "POST") {
      const dto = readJson();
      if (typeof dto.emailOutage === "boolean") db.emailOutage = dto.emailOutage;
      if (typeof dto.paymentOutage === "boolean") db.paymentOutage = dto.paymentOutage;
      saveDb(db);
      return { emailOutage: db.emailOutage, paymentOutage: db.paymentOutage };
    }
    if (path === "/api/simulator/webhook-test" && method === "POST") {
      const dto = readJson();
      if (dto.invalidSignature) throw makeError(401, "Webhook odmítnut: Neplatný HMAC podpis (HTTP 401).");
      const platba = processPayment(db, dto.externiId || `SIM-${uuid().slice(0, 12)}`, dto.vs, dto.castka, "CZK", "BRANA");
      saveDb(db);
      return { platbaId: platba.id, stav: platba.stav, poznamka: platba.poznamka };
    }
    if (path === "/api/simulator/reset-db" && method === "POST") {
      const fresh = createSeedState();
      saveDb(fresh);
      return { ok: true };
    }

    throw makeError(404, `Endpoint ${method} ${path} nebyl nalezen.`);
  }

  return { handle };
})();
