using System.Globalization;
using System.Text.RegularExpressions;
using TeriyakiBoyz.App.Data;
using TeriyakiBoyz.App.Models;

namespace TeriyakiBoyz.App.Services;

public sealed record ServiceResult<T>(bool Ok, int StatusCode, string? Error, T? Data);

public sealed class OrderWorkflowService
{
    private static readonly Regex HexRegex = new(@"^#[0-9A-Fa-f]{6}$", RegexOptions.Compiled);
    private static readonly Regex EmailRegex = new(@"^[^@\s]+@[^@\s]+\.[^@\s]+$", RegexOptions.Compiled);
    private static readonly Regex IcoRegex = new(@"^\d{8}$", RegexOptions.Compiled);

    private readonly AppDatabase _db;
    private readonly ClockService _clock;
    private readonly SecurityService _security;
    private readonly EmailService _email;
    private readonly PaymentGatewayService _paymentGateway;

    public OrderWorkflowService(
        AppDatabase db,
        ClockService clock,
        SecurityService security,
        EmailService email,
        PaymentGatewayService paymentGateway)
    {
        _db = db;
        _clock = clock;
        _security = security;
        _email = email;
        _paymentGateway = paymentGateway;
    }

    public static string FormatCzk(decimal amount)
    {
        var nfi = (NumberFormatInfo)CultureInfo.InvariantCulture.NumberFormat.Clone();
        nfi.NumberGroupSeparator = " ";
        nfi.NumberDecimalSeparator = ",";
        nfi.NumberDecimalDigits = 2;
        return $"{amount.ToString("N2", nfi)} Kč";
    }

    public static bool IsTerminal(ZakazkaStav stav) =>
        stav is ZakazkaStav.DOKONCENA or ZakazkaStav.ODMITNUTA or ZakazkaStav.ZRUSENA;

    private static int GetIntSetting(DatabaseState db, string key, int fallback)
    {
        var raw = db.Nastaveni.FirstOrDefault(n => n.Klic == key)?.Hodnota;
        return int.TryParse(raw, out var val) && val > 0 ? val : fallback;
    }

    private static string GetStringSetting(DatabaseState db, string key, string fallback) =>
        db.Nastaveni.FirstOrDefault(n => n.Klic == key)?.Hodnota ?? fallback;

    private void Transition(DatabaseState db, Zakazka zakazka, ZakazkaStav target, string puvodce, string? poznamka = null)
    {
        var from = zakazka.Stav;
        zakazka.Stav = target;
        if (IsTerminal(target) && zakazka.Ukonceno == null)
            zakazka.Ukonceno = _clock.UtcNow;

        db.Udalosti.Add(new Udalost
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazka.Id,
            ZeStavu = from,
            DoStavu = target,
            Cas = _clock.UtcNow,
            Puvodce = puvodce,
            Poznamka = poznamka
        });
    }

    // ============================================================
    // UC-01: Podat online poptávku (FR-01..FR-05, AUT-01, AUT-02)
    // ============================================================
    public Zakazka CreateInquiry(
        string jmenoNazev,
        string email,
        string adresa,
        string? ico,
        string typVozu,
        List<string> hexBarvy,
        string popisStylu,
        DateOnly? pozadovanyTermin,
        List<Priloha> prilohy)
    {
        return _db.Write(db =>
        {
            var now = _clock.UtcNow;
            db.PosledniCisloZakazky++;
            var cislo = $"ZK-{now.Year}-{db.PosledniCisloZakazky:D4}";

            var zakaznik = new Zakaznik
            {
                Id = Guid.NewGuid(),
                JmenoNazev = jmenoNazev.Trim(),
                Email = email.Trim(),
                Adresa = adresa.Trim(),
                Ico = string.IsNullOrWhiteSpace(ico) ? null : ico.Trim(),
                Vytvoreno = now,
                Anonymizovano = false
            };
            db.Zakaznici.Add(zakaznik);

            var zakazka = new Zakazka
            {
                Id = Guid.NewGuid(),
                Cislo = cislo,
                ZakaznikId = zakaznik.Id,
                Stav = ZakazkaStav.NOVA,
                TypVozu = typVozu.Trim(),
                HexBarvy = hexBarvy.Select(h => h.Trim()).Where(h => !string.IsNullOrEmpty(h)).ToList(),
                PopisStylu = popisStylu.Trim(),
                PozadovanyTermin = pozadovanyTermin,
                Token = _security.GenerateCustomerToken(),
                Prijato = now
            };
            db.Zakazky.Add(zakazka);

            foreach (var p in prilohy)
            {
                p.ZakazkaId = zakazka.Id;
                db.Prilohy.Add(p);
            }

            // Zápis vzniku zakázky (ZeStavu = null -> NOVA)
            db.Udalosti.Add(new Udalost
            {
                Id = Guid.NewGuid(),
                ZakazkaId = zakazka.Id,
                ZeStavu = null,
                DoStavu = ZakazkaStav.NOVA,
                Cas = now,
                Puvodce = "ZAKAZNIK",
                Poznamka = "Poptávka přijata z online formuláře (Start_Form)"
            });

            // FR-05: Potvrzení přijetí poptávky
            if (!string.IsNullOrWhiteSpace(zakaznik.Email))
            {
                _email.Send(
                    db,
                    zakazka.Id,
                    ZpravaTyp.POTVRZENI_PRIJETI,
                    zakaznik.Email,
                    $"Potvrzení přijetí poptávky {zakazka.Cislo}",
                    $"Dobrý den {zakaznik.JmenoNazev},\n\npotvrzujeme přijetí Vaší poptávky č. {zakazka.Cislo}. Systém nyní automaticky ověří úplnost údajů a příloh.");
            }

            // AUT-01: Automatická validace
            RunValidationLocked(db, zakazka, zakaznik);
            return zakazka;
        });
    }

    // FR-04: Doplnění údajů zákazníkem (Receive_Supplement -> Validate_Form)
    public ServiceResult<Zakazka> SubmitSupplement(
        string token,
        string jmenoNazev,
        string email,
        string adresa,
        string? ico,
        string typVozu,
        List<string> hexBarvy,
        string popisStylu,
        DateOnly? pozadovanyTermin,
        List<Priloha> novePrilohy)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Token == token);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Neplatný odkaz zakázky.", null);

            if (zakazka.Stav != ZakazkaStav.CEKA_NA_DOPLNENI)
                return new ServiceResult<Zakazka>(false, 409, "Zakázka aktuálně nečeká na doplnění údajů.", null);

            var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
            zakaznik.JmenoNazev = jmenoNazev.Trim();
            zakaznik.Email = email.Trim();
            zakaznik.Adresa = adresa.Trim();
            zakaznik.Ico = string.IsNullOrWhiteSpace(ico) ? null : ico.Trim();

            zakazka.TypVozu = typVozu.Trim();
            zakazka.HexBarvy = hexBarvy.Select(h => h.Trim()).Where(h => !string.IsNullOrEmpty(h)).ToList();
            zakazka.PopisStylu = popisStylu.Trim();
            zakazka.PozadovanyTermin = pozadovanyTermin;

            foreach (var p in novePrilohy)
            {
                p.ZakazkaId = zakazka.Id;
                db.Prilohy.Add(p);
            }

            // Přechod CEKA_NA_DOPLNENI -> NOVA -> AUT-01
            Transition(db, zakazka, ZakazkaStav.NOVA, "ZAKAZNIK", "Doplněné údaje přijaty (Receive_Supplement)");
            RunValidationLocked(db, zakazka, zakaznik);

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // AUT-01 (Validate_Form) + AUT-02 (Request_Supplement)
    private void RunValidationLocked(DatabaseState db, Zakazka zakazka, Zakaznik zakaznik)
    {
        zakazka.PocetValidaci++;
        var pass = zakazka.PocetValidaci;
        var errors = new List<ChybaKontroly>();
        var warnings = new List<ChybaKontroly>();

        void AddErr(string pole, string popis) => errors.Add(new ChybaKontroly
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazka.Id,
            Pruchod = pass,
            Pole = pole,
            Zavaznost = ChybaZavaznost.CHYBA,
            Popis = popis
        });

        void AddWarn(string pole, string popis) => warnings.Add(new ChybaKontroly
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazka.Id,
            Pruchod = pass,
            Pole = pole,
            Zavaznost = ChybaZavaznost.UPOZORNENI,
            Popis = popis
        });

        if (string.IsNullOrWhiteSpace(zakaznik.JmenoNazev))
            AddErr("Jméno / název týmu", "Pole Jméno / název týmu je povinné.");

        if (string.IsNullOrWhiteSpace(zakaznik.Email) || !EmailRegex.IsMatch(zakaznik.Email))
            AddErr("E-mail", "Zadejte platnou e-mailovou adresu.");

        if (string.IsNullOrWhiteSpace(zakaznik.Adresa))
            AddErr("Fakturační adresa", "Pole Fakturační adresa je povinné.");

        if (!string.IsNullOrWhiteSpace(zakaznik.Ico) && !IcoRegex.IsMatch(zakaznik.Ico))
            AddErr("IČO", "IČO musí obsahovat přesně 8 číslic.");

        if (string.IsNullOrWhiteSpace(zakazka.TypVozu))
            AddErr("Typ vozu", "Pole Typ vozu je povinné.");

        if (zakazka.HexBarvy.Count < 1 || zakazka.HexBarvy.Count > 10)
        {
            AddErr("HEX barvy", "Zadejte 1 až 10 HEX barev ve formátu #RRGGBB.");
        }
        else
        {
            var invalidHex = zakazka.HexBarvy.Where(h => !HexRegex.IsMatch(h)).ToList();
            if (invalidHex.Count > 0)
                AddErr("HEX barvy", $"Neplatný formát HEX barvy ({string.Join(", ", invalidHex)}). Očekávaný formát je #RRGGBB.");
        }

        if (string.IsNullOrWhiteSpace(zakazka.PopisStylu))
            AddErr("Popis stylu", "Pole Popis stylu je povinné.");

        var today = _clock.Today;
        if (zakazka.PozadovanyTermin == null || zakazka.PozadovanyTermin.Value <= today)
            AddErr("Požadovaný termín", "Požadovaný termín musí být pozdější než dnešní datum.");

        var prilohy = db.Prilohy.Where(p => p.ZakazkaId == zakazka.Id).ToList();
        var loga = prilohy.Where(p => p.Typ == PrilohaTyp.LOGO).ToList();
        var reference = prilohy.Where(p => p.Typ == PrilohaTyp.REFERENCE).ToList();

        if (loga.Count < 1)
            AddErr("Loga", "Přiložte alespoň 1 soubor s logem.");
        else if (loga.Any(l => !l.JeVektor))
            AddWarn("Loga", "Logo není ve vektorovém formátu");

        if (reference.Count < 1)
            AddErr("Vizuální reference", "Přiložte alespoň 1 vizuální referenci.");

        db.ChybyKontroly.AddRange(errors);
        db.ChybyKontroly.AddRange(warnings);

        if (errors.Count == 0)
        {
            Transition(db, zakazka, ZakazkaStav.K_TRIAZI, "SYSTEM", $"Automatická kontrola #{pass}: VALIDNÍ");
        }
        else
        {
            Transition(db, zakazka, ZakazkaStav.CEKA_NA_DOPLNENI, "SYSTEM", $"Automatická kontrola #{pass}: NEVALIDNÍ ({errors.Count} chyb)");

            // AUT-02: Automatická výzva k doplnění
            var link = $"/doplneni/{zakazka.Token}";
            var errorBullets = string.Join("\n", errors.Select(e => $"- {e.Pole}: {e.Popis}"));
            var template = GetStringSetting(db, "SABLONA_VYZVA_DOPLNENI",
                "Dobrý den, v poptávce {CISLO} chybí nebo jsou chybně vyplněny následující údaje:\n{CHYBY}\nDoplňte je prosím přes odkaz: {ODKAZ}");
            var body = template
                .Replace("{CISLO}", zakazka.Cislo)
                .Replace("{CHYBY}", errorBullets)
                .Replace("{ODKAZ}", link);

            _email.Send(
                db,
                zakazka.Id,
                ZpravaTyp.VYZVA_K_DOPLNENI,
                zakaznik.Email,
                $"Výzva k doplnění poptávky {zakazka.Cislo}",
                body,
                link);
        }
    }

    // ============================================================
    // UC-02: Triáž zakázky (FR-06, FR-07)
    // ============================================================
    public ServiceResult<Zakazka> AcceptTriage(
        Guid zakazkaId,
        Uzivatel actor,
        string rozsah,
        DateOnly? potvrzenyTermin,
        string? kapacitaPoznamka,
        decimal? cena,
        Guid? designerId)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.K_TRIAZI)
                return new ServiceResult<Zakazka>(false, 409, "Triáž lze provést pouze u zakázky ve stavu K_TRIAZI.", null);

            if (string.IsNullOrWhiteSpace(rozsah))
                return new ServiceResult<Zakazka>(false, 400, "Zadejte rozsah zakázky.", null);

            if (potvrzenyTermin == null)
                return new ServiceResult<Zakazka>(false, 400, "Zadejte potvrzený termín.", null);

            if (cena == null || cena <= 0)
                return new ServiceResult<Zakazka>(false, 400, "Zadejte platnou cenu zakázky v CZK (> 0).", null);

            if (designerId == null || !db.Uzivatele.Any(u => u.Id == designerId && u.Role == UzivatelRole.DESIGNER && u.Aktivni))
                return new ServiceResult<Zakazka>(false, 400, "Vyberte aktivního grafického designera.", null);

            zakazka.Rozsah = rozsah.Trim();
            zakazka.PotvrzenyTermin = potvrzenyTermin;
            zakazka.KapacitaPoznamka = string.IsNullOrWhiteSpace(kapacitaPoznamka) ? null : kapacitaPoznamka.Trim();
            zakazka.Cena = Math.Round(cena.Value, 2);
            zakazka.DesignerId = designerId;

            Transition(db, zakazka, ZakazkaStav.V_NAVRHU, actor.Id.ToString(), $"Triáž přijata (cena {FormatCzk(zakazka.Cena.Value)})");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> RejectTriage(Guid zakazkaId, Uzivatel actor, string zduvodneni)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.K_TRIAZI)
                return new ServiceResult<Zakazka>(false, 409, "Odmítnout v triáži lze pouze zakázku ve stavu K_TRIAZI.", null);

            var text = (zduvodneni ?? string.Empty).Trim();
            if (text.Length < 20)
                return new ServiceResult<Zakazka>(false, 400, "Zdůvodnění odmítnutí musí mít alespoň 20 znaků.", null);

            zakazka.ZduvodneniOdmitnuti = text;
            zakazka.DuvodUkonceni = DuvodUkonceni.ODMITNUTI;
            Transition(db, zakazka, ZakazkaStav.ODMITNUTA, actor.Id.ToString(), $"Odmítnuto v triáži: {text}");

            var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
            _email.Send(
                db,
                zakazka.Id,
                ZpravaTyp.ODMITNUTI,
                zakaznik.Email,
                $"Odmítnutí zakázky {zakazka.Cislo}",
                $"Dobrý den {zakaznik.JmenoNazev},\n\nbohužel nemůžeme přijmout Vaši zakázku {zakazka.Cislo}.\n\nZdůvodnění:\n{text}");

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // ============================================================
    // UC-03 / UC-05: Nahrání 3D náhledu a odeslání zákazníkovi (FR-09, FR-10)
    // ============================================================
    public ServiceResult<Zakazka> MarkPreviewReady(Guid zakazkaId, Uzivatel actor, List<Priloha> noveNahledy)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.DesignerId != actor.Id)
                return new ServiceResult<Zakazka>(false, 403, "Zakázka není přidělena tomuto designerovi.", null);

            if (zakazka.Stav is not (ZakazkaStav.V_NAVRHU or ZakazkaStav.V_REVIZI))
                return new ServiceResult<Zakazka>(false, 409, "Náhled lze nahrát pouze ve stavu V_NAVRHU nebo V_REVIZI.", null);

            foreach (var p in noveNahledy)
            {
                p.ZakazkaId = zakazka.Id;
                db.Prilohy.Add(p);
            }

            var pendingPreviews = db.Prilohy
                .Where(p => p.ZakazkaId == zakazka.Id && p.Typ == PrilohaTyp.NAHLED && p.KoloId == null)
                .ToList();

            if (pendingPreviews.Count < 1)
                return new ServiceResult<Zakazka>(false, 400, "Nahrajte alespoň 1 obrázek 3D náhledu (PNG/JPG).", null);

            zakazka.InterniPoznamka = null;
            Transition(db, zakazka, ZakazkaStav.NAHLED_K_ODESLANI, actor.Id.ToString(), $"Nahrán náhled ({pendingPreviews.Count} souborů), připraveno k odeslání");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> ReturnPreviewToDesigner(Guid zakazkaId, Uzivatel actor, string poznamka)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.NAHLED_K_ODESLANI)
                return new ServiceResult<Zakazka>(false, 409, "Vrátit náhled lze jen ve stavu NAHLED_K_ODESLANI.", null);

            var target = zakazka.ZpracovanaRevize ? ZakazkaStav.V_REVIZI : ZakazkaStav.V_NAVRHU;
            zakazka.InterniPoznamka = string.IsNullOrWhiteSpace(poznamka) ? "Vráceno manažerem k úpravě." : poznamka.Trim();
            Transition(db, zakazka, target, actor.Id.ToString(), $"Náhled vrácen designerovi: {zakazka.InterniPoznamka}");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> SendPreviewToCustomer(Guid zakazkaId, Uzivatel actor)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.NAHLED_K_ODESLANI)
                return new ServiceResult<Zakazka>(false, 409, "Odeslat náhled lze pouze ve stavu NAHLED_K_ODESLANI.", null);

            var pendingPreviews = db.Prilohy
                .Where(p => p.ZakazkaId == zakazka.Id && p.Typ == PrilohaTyp.NAHLED && p.KoloId == null)
                .ToList();
            if (pendingPreviews.Count < 1)
                return new ServiceResult<Zakazka>(false, 400, "K zakázce chybí nahraný náhled pro toto kolo.", null);

            var nextPoradi = db.KolaSchvalovani.Where(k => k.ZakazkaId == zakazka.Id).Select(k => k.Poradi).DefaultIfEmpty(0).Max() + 1;
            var kolo = new KoloSchvalovani
            {
                Id = Guid.NewGuid(),
                ZakazkaId = zakazka.Id,
                Poradi = nextPoradi,
                Odeslano = _clock.UtcNow
            };
            db.KolaSchvalovani.Add(kolo);

            foreach (var p in pendingPreviews)
                p.KoloId = kolo.Id;

            Transition(db, zakazka, ZakazkaStav.CEKA_NA_ZPETNOU_VAZBU, actor.Id.ToString(), $"Odeslán náhled – Kolo schvalování #{nextPoradi}");

            var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
            var link = $"/zpetna-vazba/{zakazka.Token}";
            _email.Send(
                db,
                zakazka.Id,
                ZpravaTyp.NAHLED,
                zakaznik.Email,
                $"3D náhled návrhu k zakázce {zakazka.Cislo} (kolo #{nextPoradi})",
                $"Dobrý den {zakaznik.JmenoNazev},\n\nposíláme Vám 3D náhled polepu k zakázce {zakazka.Cislo} (kolo schvalování #{nextPoradi}).\nNáhled si prohlédněte a odešlete jednu konsolidovanou zpětnou vazbu přes odkaz:\n{link}",
                link);

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // ============================================================
    // UC-04: Konsolidovaná zpětná vazba a limit revizí (FR-11, FR-12)
    // ============================================================
    public ServiceResult<Zakazka> SubmitFeedback(string token, KoloRozhodnuti rozhodnuti, List<string>? pripominky)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Token == token);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Neplatný odkaz zakázky.", null);

            var latestKolo = db.KolaSchvalovani
                .Where(k => k.ZakazkaId == zakazka.Id)
                .OrderByDescending(k => k.Poradi)
                .FirstOrDefault();

            if (latestKolo == null)
                return new ServiceResult<Zakazka>(false, 409, "Pro tuto zakázku zatím nebyl odeslán žádný náhled.", null);

            // AC-18: Jedno kolo lze odeslat pouze jednou
            if (latestKolo.Rozhodnuti != null)
                return new ServiceResult<Zakazka>(false, 409, "Zpětná vazba k tomuto kolu již byla odeslána", null);

            if (zakazka.Stav != ZakazkaStav.CEKA_NA_ZPETNOU_VAZBU)
                return new ServiceResult<Zakazka>(false, 409, "Zakázka aktuálně nečeká na zpětnou vazbu.", null);

            if (rozhodnuti == KoloRozhodnuti.PRIPOMINKY)
            {
                var body = (pripominky ?? new List<string>())
                    .Select(b => b.Trim())
                    .Where(b => !string.IsNullOrEmpty(b))
                    .ToList();

                // AC-17: Povinný alespoň 1 bod
                if (body.Count < 1)
                    return new ServiceResult<Zakazka>(false, 400, "Při volbě „Mám připomínky“ vyplňte alespoň 1 bod změny.", null);

                latestKolo.Rozhodnuti = KoloRozhodnuti.PRIPOMINKY;
                latestKolo.Pripominky = body;
                latestKolo.OdpovedPrijata = _clock.UtcNow;

                var limitRevizi = GetIntSetting(db, "LIMIT_REVIZI", 2);
                if (zakazka.PocetBezplatnychRevizi < limitRevizi)
                {
                    zakazka.PocetBezplatnychRevizi++;
                    latestKolo.TypRevize = TypRevize.BEZPLATNA;
                    zakazka.ZpracovanaRevize = true;
                    Transition(db, zakazka, ZakazkaStav.V_REVIZI, "ZAKAZNIK",
                        $"Připomínky přijaty ({body.Count} bodů) – bezplatná revize {zakazka.PocetBezplatnychRevizi}/{limitRevizi}");
                }
                else
                {
                    Transition(db, zakazka, ZakazkaStav.K_NABIDCE_PLACENE_REVIZE, "ZAKAZNIK",
                        $"Připomínky přijaty ({body.Count} bodů) – limit bezplatných revizí ({limitRevizi}) vyčerpán");
                }
            }
            else
            {
                latestKolo.Rozhodnuti = KoloRozhodnuti.SCHVALENO;
                latestKolo.OdpovedPrijata = _clock.UtcNow;

                // AUT-03: Automatická faktura s platebním odkazem -> CEKA_NA_PLATBU
                IssueBasicInvoiceLocked(db, zakazka);
            }

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // ============================================================
    // UC-06: Placená revize a doplatková faktura (FR-14..FR-16, AUT-07)
    // ============================================================
    public ServiceResult<Zakazka> OfferPaidRevision(Guid zakazkaId, Uzivatel actor, decimal? cena)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.K_NABIDCE_PLACENE_REVIZE)
                return new ServiceResult<Zakazka>(false, 409, "Nabídku placené revize lze odeslat pouze ve stavu K_NABIDCE_PLACENE_REVIZE.", null);

            if (cena == null || cena <= 0)
                return new ServiceResult<Zakazka>(false, 400, "Zadejte cenu placené revize větší než 0 CZK.", null);

            var latestKolo = db.KolaSchvalovani
                .Where(k => k.ZakazkaId == zakazka.Id)
                .OrderByDescending(k => k.Poradi)
                .First();

            var nabidka = new NabidkaPlaceneRevize
            {
                Id = Guid.NewGuid(),
                ZakazkaId = zakazka.Id,
                KoloId = latestKolo.Id,
                Cena = Math.Round(cena.Value, 2),
                Odeslano = _clock.UtcNow
            };
            db.NabidkyRevizi.Add(nabidka);

            Transition(db, zakazka, ZakazkaStav.CEKA_NA_ROZHODNUTI_O_REVIZI, actor.Id.ToString(),
                $"Odeslána nabídka placené revize za {FormatCzk(nabidka.Cena)}");

            var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
            var link = $"/rozhodnuti-revize/{zakazka.Token}";
            _email.Send(
                db,
                zakazka.Id,
                ZpravaTyp.NABIDKA_REVIZE,
                zakaznik.Email,
                $"Nabídka placené revize k zakázce {zakazka.Cislo}",
                $"Dobrý den {zakaznik.JmenoNazev},\n\nbezplatné revize k zakázce {zakazka.Cislo} byly vyčerpány. Nabízíme zpracování dodatečné placené revize za {FormatCzk(nabidka.Cena)}.\nPotvrďte nebo odmítněte nabídku přes odkaz:\n{link}",
                link);

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> DecidePaidRevision(string token, NabidkaRozhodnuti rozhodnuti)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Token == token);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Neplatný odkaz zakázky.", null);

            if (zakazka.Stav != ZakazkaStav.CEKA_NA_ROZHODNUTI_O_REVIZI)
                return new ServiceResult<Zakazka>(false, 409, "Zakázka aktuálně nečeká na rozhodnutí o placené revizi.", null);

            var nabidka = db.NabidkyRevizi
                .Where(n => n.ZakazkaId == zakazka.Id)
                .OrderByDescending(n => n.Odeslano)
                .FirstOrDefault();
            if (nabidka == null || nabidka.Rozhodnuti != null)
                return new ServiceResult<Zakazka>(false, 409, "O této nabídce již bylo rozhodnuto.", null);

            nabidka.Rozhodnuti = rozhodnuti;
            nabidka.Rozhodnuto = _clock.UtcNow;

            if (rozhodnuti == NabidkaRozhodnuti.SOUHLAS)
            {
                // AUT-07: Doplatková faktura
                IssueRevisionInvoiceLocked(db, zakazka, nabidka);
            }
            else
            {
                // AUT-06: Zrušení z důvodu nesouhlasu s placenou revizí
                CancelOrderLocked(db, zakazka, DuvodUkonceni.NESOUHLAS_S_PLACENOU_REVIZI, "ZAKAZNIK", "Zákazník nesouhlasil s placenou revizí");
            }

            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // ============================================================
    // AUT-03 & AUT-07: Vystavení základní / doplatkové faktury
    // ============================================================
    private Faktura IssueBasicInvoiceLocked(DatabaseState db, Zakazka zakazka)
    {
        var now = _clock.UtcNow;
        var splatnostDni = GetIntSetting(db, "SPLATNOST_DNI", 7);
        var lhutaPoUpomince = GetIntSetting(db, "LHUTA_PO_UPOMINCE_DNI", 3);
        var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);

        db.PosledniCisloFaktury++;
        var cislo = $"{now.Year}{db.PosledniCisloFaktury:D4}";
        var castka = zakazka.Cena ?? 0m;

        var gw = _paymentGateway.CreatePaymentLink(cislo, castka, $"Zakázka {zakazka.Cislo}");
        var faktura = new Faktura
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazka.Id,
            Cislo = cislo,
            Typ = FakturaTyp.ZAKLADNI,
            Castka = castka,
            Vystaveno = DateOnly.FromDateTime(now),
            Splatnost = DateOnly.FromDateTime(now.AddDays(splatnostDni)),
            VystavenoUtc = now,
            SplatnostUtc = now.AddDays(splatnostDni),
            PlatebniOdkaz = gw.PaymentUrl,
            Stav = FakturaStav.VYSTAVENA,
            OdberatelJmeno = zakaznik.JmenoNazev,
            OdberatelAdresa = zakaznik.Adresa,
            OdberatelIco = zakaznik.Ico,
            OdberatelEmail = zakaznik.Email,
            LhutaPoUpominceDni = lhutaPoUpomince
        };
        db.Faktury.Add(faktura);

        Transition(db, zakazka, ZakazkaStav.CEKA_NA_PLATBU, "SYSTEM",
            $"Návrh schválen; vystavena faktura č. {faktura.Cislo} ({FormatCzk(faktura.Castka)}, splatnost +{splatnostDni} dní)");

        var template = GetStringSetting(db, "SABLONA_FAKTURA",
            "Dobrý den, Váš návrh pro zakázku {CISLO} byl schválen. Vystavili jsme fakturu č. {VS} na částku {CASTKA} se splatností do {SPLATNOST}. Platební odkaz: {ODKAZ}");
        var odkazText = faktura.PlatebniOdkaz ?? "Bankovní převod: č. ú. 123456789/0800, VS " + faktura.Cislo;
        var body = template
            .Replace("{CISLO}", zakazka.Cislo)
            .Replace("{VS}", faktura.Cislo)
            .Replace("{CASTKA}", FormatCzk(faktura.Castka))
            .Replace("{SPLATNOST}", faktura.Splatnost.ToString("dd.MM.yyyy"))
            .Replace("{ODKAZ}", odkazText);

        if (!gw.Ok)
            body += $"\n\nPoznámka: {gw.Error}";

        _email.Send(db, zakazka.Id, ZpravaTyp.FAKTURA, zakaznik.Email,
            $"Faktura č. {faktura.Cislo} k zakázce {zakazka.Cislo}", body, faktura.PlatebniOdkaz);

        return faktura;
    }

    private Faktura IssueRevisionInvoiceLocked(DatabaseState db, Zakazka zakazka, NabidkaPlaceneRevize nabidka)
    {
        var now = _clock.UtcNow;
        var lhutaDoplatek = GetIntSetting(db, "LHUTA_DOPLATEK_DNI", 7);
        var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);

        db.PosledniCisloFaktury++;
        var cislo = $"{now.Year}{db.PosledniCisloFaktury:D4}";

        var gw = _paymentGateway.CreatePaymentLink(cislo, nabidka.Cena, $"Placená revize {zakazka.Cislo}");
        var faktura = new Faktura
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazka.Id,
            NabidkaId = nabidka.Id,
            Cislo = cislo,
            Typ = FakturaTyp.DOPLATKOVA,
            Castka = nabidka.Cena,
            Vystaveno = DateOnly.FromDateTime(now),
            Splatnost = DateOnly.FromDateTime(now.AddDays(lhutaDoplatek)),
            VystavenoUtc = now,
            SplatnostUtc = now.AddDays(lhutaDoplatek),
            PlatebniOdkaz = gw.PaymentUrl,
            Stav = FakturaStav.VYSTAVENA,
            OdberatelJmeno = zakaznik.JmenoNazev,
            OdberatelAdresa = zakaznik.Adresa,
            OdberatelIco = zakaznik.Ico,
            OdberatelEmail = zakaznik.Email
        };
        db.Faktury.Add(faktura);

        Transition(db, zakazka, ZakazkaStav.CEKA_NA_DOPLATEK, "SYSTEM",
            $"Placená revize odsouhlasena; vystavena doplatková faktura č. {faktura.Cislo} ({FormatCzk(faktura.Castka)}, splatnost +{lhutaDoplatek} dní)");

        var odkazText = faktura.PlatebniOdkaz ?? "Bankovní převod: č. ú. 123456789/0800, VS " + faktura.Cislo;
        _email.Send(
            db,
            zakazka.Id,
            ZpravaTyp.DOPLATKOVA_FAKTURA,
            zakaznik.Email,
            $"Doplatková faktura č. {faktura.Cislo} k zakázce {zakazka.Cislo}",
            $"Dobrý den {zakaznik.JmenoNazev},\n\nděkujeme za souhlas s placenou revizí k zakázce {zakazka.Cislo}.\nVystavili jsme doplatkovou fakturu č. {faktura.Cislo} na částku {FormatCzk(faktura.Castka)} se splatností do {faktura.Splatnost:dd.MM.yyyy}.\nPlatební odkaz: {odkazText}",
            faktura.PlatebniOdkaz);

        return faktura;
    }

    // ============================================================
    // AUT-04: Automatické párování plateb + ruční přiřazení (FR-18)
    // ============================================================
    public ServiceResult<Platba> ProcessPaymentNotification(string externiId, string? vs, decimal castka, string mena, PlatbaZdroj zdroj = PlatbaZdroj.BRANA)
    {
        return _db.Write(db =>
        {
            var extId = string.IsNullOrWhiteSpace(externiId) ? $"EXT-{Guid.NewGuid():N}" : externiId.Trim();

            // Idempotence dle externi_id
            var existing = db.Platby.FirstOrDefault(p => p.ExterniId == extId);
            if (existing != null)
                return new ServiceResult<Platba>(true, 200, null, existing);

            var now = _clock.UtcNow;
            var faktura = string.IsNullOrWhiteSpace(vs)
                ? null
                : db.Faktury.FirstOrDefault(f => f.Cislo == vs.Trim());

            var canMatch = faktura != null
                && faktura.Stav is FakturaStav.VYSTAVENA or FakturaStav.PO_SPLATNOSTI
                && castka >= faktura.Castka
                && string.Equals(mena, "CZK", StringComparison.OrdinalIgnoreCase);

            var platba = new Platba
            {
                Id = Guid.NewGuid(),
                FakturaId = canMatch ? faktura!.Id : null,
                ExterniId = extId,
                Vs = string.IsNullOrWhiteSpace(vs) ? null : vs.Trim(),
                Castka = Math.Round(castka, 2),
                Mena = string.IsNullOrWhiteSpace(mena) ? "CZK" : mena.ToUpperInvariant(),
                Prijato = now,
                Stav = canMatch ? PlatbaStav.SPAROVANA : PlatbaStav.NESPAROVANA,
                Zdroj = zdroj,
                Poznamka = canMatch
                    ? $"Automaticky spárováno s fakturou {faktura!.Cislo}"
                    : faktura == null
                        ? "Neznámý variabilní symbol"
                        : faktura.Stav == FakturaStav.ZRUSENA
                            ? "Faktura je zrušena"
                            : faktura.Stav == FakturaStav.UHRAZENA
                                ? "Faktura je již uhrazena"
                                : $"Nižší částka ({FormatCzk(castka)} < {FormatCzk(faktura.Castka)})"
            };
            db.Platby.Add(platba);

            if (canMatch && faktura != null)
            {
                ApplyInvoicePaidLocked(db, faktura, "SYSTEM", $"Platba {platba.ExterniId} ({FormatCzk(platba.Castka)}) spárována");
            }

            return new ServiceResult<Platba>(true, 200, null, platba);
        });
    }

    public ServiceResult<Platba> ConfirmPaymentManually(Guid fakturaId, Uzivatel actor, string poznamka, Guid? nesparovanaPlatbaId = null)
    {
        return _db.Write(db =>
        {
            var faktura = db.Faktury.FirstOrDefault(f => f.Id == fakturaId);
            if (faktura == null)
                return new ServiceResult<Platba>(false, 404, "Faktura nenalezena.", null);

            if (faktura.Stav is not (FakturaStav.VYSTAVENA or FakturaStav.PO_SPLATNOSTI))
                return new ServiceResult<Platba>(false, 409, "Faktura není v neuhrazeném stavu.", null);

            var note = string.IsNullOrWhiteSpace(poznamka) ? "Ruční potvrzení platby." : poznamka.Trim();
            Platba platba;

            if (nesparovanaPlatbaId.HasValue)
            {
                var unmatched = db.Platby.FirstOrDefault(p => p.Id == nesparovanaPlatbaId.Value && p.Stav == PlatbaStav.NESPAROVANA);
                if (unmatched == null)
                    return new ServiceResult<Platba>(false, 404, "Nespárovaná platba nenalezena.", null);

                unmatched.FakturaId = faktura.Id;
                unmatched.Stav = PlatbaStav.RUCNE_POTVRZENA;
                unmatched.Poznamka = $"{unmatched.Poznamka} | Ručně přiřadil {actor.Jmeno}: {note}";
                platba = unmatched;
            }
            else
            {
                platba = new Platba
                {
                    Id = Guid.NewGuid(),
                    FakturaId = faktura.Id,
                    ExterniId = $"MANUAL-{Guid.NewGuid():N}"[..20],
                    Vs = faktura.Cislo,
                    Castka = faktura.Castka,
                    Mena = "CZK",
                    Prijato = _clock.UtcNow,
                    Stav = PlatbaStav.RUCNE_POTVRZENA,
                    Zdroj = PlatbaZdroj.RUCNE,
                    Poznamka = $"Ručně potvrdil {actor.Jmeno}: {note}"
                };
                db.Platby.Add(platba);
            }

            ApplyInvoicePaidLocked(db, faktura, actor.Id.ToString(), $"Ručně potvrzena platba faktury {faktura.Cislo}: {note}");
            return new ServiceResult<Platba>(true, 200, null, platba);
        });
    }

    private void ApplyInvoicePaidLocked(DatabaseState db, Faktura faktura, string puvodce, string poznamka)
    {
        faktura.Stav = FakturaStav.UHRAZENA;
        faktura.Uhrazeno = _clock.UtcNow;

        var zakazka = db.Zakazky.First(z => z.Id == faktura.ZakazkaId);
        if (faktura.Typ == FakturaTyp.ZAKLADNI && zakazka.Stav is ZakazkaStav.CEKA_NA_PLATBU or ZakazkaStav.PO_UPOMINCE)
        {
            Transition(db, zakazka, ZakazkaStav.K_EXPORTU, puvodce, poznamka);
        }
        else if (faktura.Typ == FakturaTyp.DOPLATKOVA && zakazka.Stav == ZakazkaStav.CEKA_NA_DOPLATEK)
        {
            var latestKolo = db.KolaSchvalovani
                .Where(k => k.ZakazkaId == zakazka.Id)
                .OrderByDescending(k => k.Poradi)
                .FirstOrDefault();
            if (latestKolo != null)
                latestKolo.TypRevize = TypRevize.PLACENA;

            zakazka.ZpracovanaRevize = true;
            Transition(db, zakazka, ZakazkaStav.V_REVIZI, puvodce, $"Doplatek uhrazen – placená revize ({poznamka})");
        }
    }

    // ============================================================
    // IF-04 / AUT-05 & AUT-06: Vyhodnocení časovačů P7D a P3D
    // ============================================================
    public int EvaluateTimers()
    {
        return _db.Write(db =>
        {
            var now = _clock.UtcNow;
            var actions = 0;

            foreach (var zakazka in db.Zakazky.ToList())
            {
                if (IsTerminal(zakazka.Stav))
                    continue;

                // 1) Základní faktura po splatnosti -> AUT-05 (Upomínka -> PO_UPOMINCE)
                if (zakazka.Stav == ZakazkaStav.CEKA_NA_PLATBU)
                {
                    var faktura = db.Faktury
                        .Where(f => f.ZakazkaId == zakazka.Id && f.Typ == FakturaTyp.ZAKLADNI && f.Stav == FakturaStav.VYSTAVENA)
                        .OrderByDescending(f => f.VystavenoUtc)
                        .FirstOrDefault();

                    if (faktura != null && now >= faktura.SplatnostUtc)
                    {
                        var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
                        var template = GetStringSetting(db, "SABLONA_UPOMINKA",
                            "Dobrý den, faktura č. {VS} k zakázce {CISLO} na částku {CASTKA} je po splatnosti. Uhradit ji můžete v dodatečné lhůtě {LHUTA} dnů přes odkaz: {ODKAZ}");
                        var body = template
                            .Replace("{CISLO}", zakazka.Cislo)
                            .Replace("{VS}", faktura.Cislo)
                            .Replace("{CASTKA}", FormatCzk(faktura.Castka))
                            .Replace("{LHUTA}", faktura.LhutaPoUpominceDni.ToString())
                            .Replace("{ODKAZ}", faktura.PlatebniOdkaz ?? $"VS {faktura.Cislo}");

                        var msg = _email.Send(db, zakazka.Id, ZpravaTyp.UPOMINKA, zakaznik.Email,
                            $"Upomínka k faktuře č. {faktura.Cislo} ({zakazka.Cislo})", body, faktura.PlatebniOdkaz);

                        // AUT-05: časovač dodatečné lhůty se spustí až od úspěšného odeslání upomínky
                        if (msg.Stav == ZpravaStav.ODESLANO)
                        {
                            faktura.Stav = FakturaStav.PO_SPLATNOSTI;
                            faktura.UpominkaOdeslana = now;
                            Transition(db, zakazka, ZakazkaStav.PO_UPOMINCE, "SYSTEM",
                                $"Splatnost faktury {faktura.Cislo} uplynula; odeslána upomínka (dodatečná lhůta {faktura.LhutaPoUpominceDni} dny)");
                            actions++;
                        }
                    }
                }
                // 2) Vypršení dodatečné lhůty po upomínce (P3D) -> AUT-06 (Zrušení)
                else if (zakazka.Stav == ZakazkaStav.PO_UPOMINCE)
                {
                    var faktura = db.Faktury
                        .Where(f => f.ZakazkaId == zakazka.Id && f.Typ == FakturaTyp.ZAKLADNI && f.Stav == FakturaStav.PO_SPLATNOSTI)
                        .OrderByDescending(f => f.VystavenoUtc)
                        .FirstOrDefault();

                    if (faktura?.UpominkaOdeslana != null && now >= faktura.UpominkaOdeslana.Value.AddDays(faktura.LhutaPoUpominceDni))
                    {
                        CancelOrderLocked(db, zakazka, DuvodUkonceni.NEUHRAZENO_PO_UPOMINCE, "SYSTEM",
                            $"Dodatečná lhůta ({faktura.LhutaPoUpominceDni} dny) po upomínce uplynula bez úhrady");
                        actions++;
                    }
                }
                // 3) Vypršení lhůty pro doplatek placené revize (P7D) -> AUT-06 (Zrušení)
                else if (zakazka.Stav == ZakazkaStav.CEKA_NA_DOPLATEK)
                {
                    var faktura = db.Faktury
                        .Where(f => f.ZakazkaId == zakazka.Id && f.Typ == FakturaTyp.DOPLATKOVA && f.Stav == FakturaStav.VYSTAVENA)
                        .OrderByDescending(f => f.VystavenoUtc)
                        .FirstOrDefault();

                    if (faktura != null && now >= faktura.SplatnostUtc)
                    {
                        CancelOrderLocked(db, zakazka, DuvodUkonceni.NEUHRAZEN_DOPLATEK, "SYSTEM",
                            $"Lhůta pro úhradu doplatkové faktury {faktura.Cislo} uplynula");
                        actions++;
                    }
                }
            }

            return actions;
        });
    }

    private void CancelOrderLocked(DatabaseState db, Zakazka zakazka, DuvodUkonceni duvod, string puvodce, string poznamka)
    {
        if (IsTerminal(zakazka.Stav))
            return;

        foreach (var f in db.Faktury.Where(f => f.ZakazkaId == zakazka.Id && f.Stav is FakturaStav.VYSTAVENA or FakturaStav.PO_SPLATNOSTI))
        {
            f.Stav = FakturaStav.ZRUSENA;
        }

        zakazka.DuvodUkonceni = duvod;
        Transition(db, zakazka, ZakazkaStav.ZRUSENA, puvodce, poznamka);

        var duvodText = duvod switch
        {
            DuvodUkonceni.NESOUHLAS_S_PLACENOU_REVIZI => "nesouhlas s nabídkou placené revize",
            DuvodUkonceni.NEUHRAZEN_DOPLATEK => "neuhrazení doplatkové faktury ve lhůtě",
            DuvodUkonceni.NEUHRAZENO_PO_UPOMINCE => "neuhrazení faktury ani v dodatečné lhůtě po upomínce",
            _ => "zrušení zakázky"
        };

        var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
        var template = GetStringSetting(db, "SABLONA_ZRUSENI", "Dobrý den, zakázka {CISLO} byla zrušena z důvodu: {DUVOD}.");
        var body = template
            .Replace("{CISLO}", zakazka.Cislo)
            .Replace("{DUVOD}", duvodText);

        _email.Send(db, zakazka.Id, ZpravaTyp.OZNAMENI_O_ZRUSENI, zakaznik.Email,
            $"Oznámení o zrušení zakázky {zakazka.Cislo}", body);
    }

    // ============================================================
    // UC-08: Export finálních souborů a předání zákazníkovi (FR-21, FR-22)
    // ============================================================
    public ServiceResult<Zakazka> CompleteFinalExport(Guid zakazkaId, Uzivatel actor, List<Priloha> noveSoubory, bool souboryZkontrolovany)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.DesignerId != actor.Id)
                return new ServiceResult<Zakazka>(false, 403, "Zakázka není přidělena tomuto designerovi.", null);

            // AC-39: Striktní blokace exportu před zaplacením (HTTP 409)
            if (zakazka.Stav != ZakazkaStav.K_EXPORTU)
                return new ServiceResult<Zakazka>(false, 409, "Export finálních souborů je dostupný až po potvrzení platby (stav K_EXPORTU).", null);

            foreach (var p in noveSoubory)
            {
                p.ZakazkaId = zakazka.Id;
                db.Prilohy.Add(p);
            }

            var finalFiles = db.Prilohy.Where(p => p.ZakazkaId == zakazka.Id && p.Typ == PrilohaTyp.FINALNI_SOUBOR).ToList();
            if (finalFiles.Count < 1)
                return new ServiceResult<Zakazka>(false, 400, "Nahrajte alespoň 1 finální soubor.", null);

            // AC-40: Povinné zaškrtnutí kontroly
            if (!souboryZkontrolovany)
                return new ServiceResult<Zakazka>(false, 400, "Před dokončením exportu zaškrtněte potvrzení „Soubory zkontrolovány“.", null);

            zakazka.SouboryZkontrolovany = true;
            zakazka.InterniPoznamka = null;
            Transition(db, zakazka, ZakazkaStav.K_ODESLANI, actor.Id.ToString(), $"Finální soubory ({finalFiles.Count}) nahrány a zkontrolovány");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> ReturnExportToDesigner(Guid zakazkaId, Uzivatel actor, string poznamka)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.K_ODESLANI)
                return new ServiceResult<Zakazka>(false, 409, "Vrátit finální soubory lze jen ve stavu K_ODESLANI.", null);

            zakazka.SouboryZkontrolovany = false;
            zakazka.InterniPoznamka = string.IsNullOrWhiteSpace(poznamka) ? "Nalezena chyba ve finálních souborech." : poznamka.Trim();
            Transition(db, zakazka, ZakazkaStav.K_EXPORTU, actor.Id.ToString(), $"Finální soubory vráceny designerovi: {zakazka.InterniPoznamka}");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    public ServiceResult<Zakazka> DeliverFinalFiles(Guid zakazkaId, Uzivatel actor)
    {
        return _db.Write(db =>
        {
            var zakazka = db.Zakazky.FirstOrDefault(z => z.Id == zakazkaId);
            if (zakazka == null)
                return new ServiceResult<Zakazka>(false, 404, "Zakázka nenalezena.", null);

            if (zakazka.Stav != ZakazkaStav.K_ODESLANI)
                return new ServiceResult<Zakazka>(false, 409, "Odeslat finální soubory lze pouze ve stavu K_ODESLANI.", null);

            var zakaznik = db.Zakaznici.First(c => c.Id == zakazka.ZakaznikId);
            var link = $"/stazeni/{zakazka.Token}";
            var msg = _email.Send(
                db,
                zakazka.Id,
                ZpravaTyp.FINALNI_SOUBORY,
                zakaznik.Email,
                $"Finální soubory k zakázce {zakazka.Cislo}",
                $"Dobrý den {zakaznik.JmenoNazev},\n\nVaše zakázka {zakazka.Cislo} je kompletní! Finální soubory polepu si můžete stáhnout přes odkaz:\n{link}",
                link);

            // UC-08 E2: Stav DOKONCENA až po úspěšném předání e-mailové službě
            if (msg.Stav != ZpravaStav.ODESLANO)
            {
                return new ServiceResult<Zakazka>(false, 502,
                    "Nepodařilo se odeslat e-mail s finálními soubory (IF-01 výpadek). Zpráva byla označena jako CHYBA a zakázka zůstává ve stavu K_ODESLANI.", null);
            }

            Transition(db, zakazka, ZakazkaStav.DOKONCENA, actor.Id.ToString(), "Finální soubory odeslány zákazníkovi (End_Success)");
            return new ServiceResult<Zakazka>(true, 200, null, zakazka);
        });
    }

    // ============================================================
    // NFR-08 / AC-55: GDPR anonymizace zákazníka (pouze Majitel)
    // ============================================================
    public ServiceResult<Zakaznik> AnonymizeCustomer(Guid zakaznikId, Uzivatel actor)
    {
        return _db.Write(db =>
        {
            var zakaznik = db.Zakaznici.FirstOrDefault(c => c.Id == zakaznikId);
            if (zakaznik == null)
                return new ServiceResult<Zakaznik>(false, 404, "Zákazník nenalezen.", null);

            zakaznik.JmenoNazev = "ANONYMIZOVÁNO";
            zakaznik.Email = "anonymizovano@gdpr.local";
            zakaznik.Adresa = "ANONYMIZOVÁNO";
            zakaznik.Ico = null;
            zakaznik.Anonymizovano = true;

            var zakazkyIds = db.Zakazky.Where(z => z.ZakaznikId == zakaznik.Id).Select(z => z.Id).ToHashSet();
            foreach (var z in db.Zpravy.Where(m => zakazkyIds.Contains(m.ZakazkaId)))
            {
                z.Prijemce = "anonymizovano@gdpr.local";
            }

            foreach (var zId in zakazkyIds)
            {
                var z = db.Zakazky.First(o => o.Id == zId);
                db.Udalosti.Add(new Udalost
                {
                    Id = Guid.NewGuid(),
                    ZakazkaId = zId,
                    ZeStavu = z.Stav,
                    DoStavu = z.Stav,
                    Cas = _clock.UtcNow,
                    Puvodce = actor.Id.ToString(),
                    Poznamka = "Provedena GDPR anonymizace osobních údajů zákazníka (faktury zachovány)."
                });
            }

            return new ServiceResult<Zakaznik>(true, 200, null, zakaznik);
        });
    }

    // ============================================================
    // UC-09 / FR-25: Report 4 metrik TO-BE
    // ============================================================
    public object ComputeMetrics(DateOnly? from, DateOnly? to)
    {
        return _db.Read(db =>
        {
            var start = (from ?? DateOnly.FromDateTime(_clock.UtcNow.AddDays(-30))).ToDateTime(TimeOnly.MinValue);
            var end = (to ?? _clock.Today).ToDateTime(TimeOnly.MaxValue);

            var orders = db.Zakazky.Where(z => z.Prijato >= start && z.Prijato <= end).ToList();
            var orderIds = orders.Select(o => o.Id).ToHashSet();

            // 1. Podíl poptávek kompletních při prvním podání
            var validatedOrders = orders.Where(o => o.PocetValidaci >= 1).ToList();
            double? firstPassRate = null;
            if (validatedOrders.Count > 0)
            {
                var validFirstTime = validatedOrders.Count(o =>
                    !db.ChybyKontroly.Any(c => c.ZakazkaId == o.Id && c.Pruchod == 1 && c.Zavaznost == ChybaZavaznost.CHYBA));
                firstPassRate = Math.Round((double)validFirstTime / validatedOrders.Count * 100.0, 1);
            }

            // 2. Průměrný počet kol schvalování
            var ordersWithRounds = orders
                .Select(o => db.KolaSchvalovani.Count(k => k.ZakazkaId == o.Id))
                .Where(c => c > 0)
                .ToList();
            double? avgRounds = ordersWithRounds.Count > 0 ? Math.Round(ordersWithRounds.Average(), 2) : null;

            // 3. Průměrná průběžná doba (NOVA -> DOKONCENA ve dnech)
            var completed = orders.Where(o => o.Stav == ZakazkaStav.DOKONCENA && o.Ukonceno.HasValue).ToList();
            double? avgLeadTimeDays = completed.Count > 0
                ? Math.Round(completed.Average(o => (o.Ukonceno!.Value - o.Prijato).TotalDays), 2)
                : null;

            // 4. Podíl plateb uhrazených později než 3 dny po splatnosti
            var paidBasicInvoices = db.Faktury
                .Where(f => orderIds.Contains(f.ZakazkaId) && f.Typ == FakturaTyp.ZAKLADNI && f.Stav == FakturaStav.UHRAZENA && f.Uhrazeno.HasValue)
                .ToList();
            double? latePaymentsRate = null;
            if (paidBasicInvoices.Count > 0)
            {
                var lateCount = paidBasicInvoices.Count(f => f.Uhrazeno!.Value > f.SplatnostUtc.AddDays(3));
                latePaymentsRate = Math.Round((double)lateCount / paidBasicInvoices.Count * 100.0, 1);
            }

            return new
            {
                obdobiOd = DateOnly.FromDateTime(start),
                obdobiDo = DateOnly.FromDateTime(end),
                celkemZakazek = orders.Count,
                dokoncenychZakazek = completed.Count,
                odmitnutychZakazek = orders.Count(o => o.Stav == ZakazkaStav.ODMITNUTA),
                zrusenychZakazek = orders.Count(o => o.Stav == ZakazkaStav.ZRUSENA),
                poptavkyKompletniNapoprvePct = firstPassRate,
                cilKompletniNapoprve = "≥ 90 %",
                prumernyPocetKolSchvalovani = avgRounds,
                cilPocetKol = "≤ 1,5",
                prumernaPrubeznaDobaDni = avgLeadTimeDays,
                cilPrubeznaDoba = "cca 9 dní",
                podilPlatebPozdejiNez3DnyPct = latePaymentsRate,
                cilPozdniPlatby = "< 5 %"
            };
        });
    }
}
