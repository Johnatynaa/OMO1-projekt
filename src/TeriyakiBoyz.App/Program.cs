using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;
using TeriyakiBoyz.App.Data;
using TeriyakiBoyz.App.Models;
using TeriyakiBoyz.App.Services;

var builder = WebApplication.CreateBuilder(args);

builder.WebHost.ConfigureKestrel(options =>
{
    options.Limits.MaxRequestBodySize = 110L * 1024 * 1024; // 110 MB, aplikační kontrola hlídá 25 MB / 100 MB (NFR-11)
});

builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = 110L * 1024 * 1024;
});

builder.Services.AddSingleton<ClockService>();
builder.Services.AddSingleton<SecurityService>();
builder.Services.AddSingleton<AppDatabase>();
builder.Services.AddSingleton<FileStorageService>();
builder.Services.AddSingleton<EmailService>();
builder.Services.AddSingleton<PaymentGatewayService>();
builder.Services.AddSingleton<OrderWorkflowService>();
builder.Services.AddHostedService<TimerSchedulerHostedService>();

var app = builder.Build();

app.Use(async (ctx, next) =>
{
    var p = ctx.Request.Path.Value ?? "";
    var idx = p.IndexOf("/css/", StringComparison.OrdinalIgnoreCase);
    if (idx > 0) ctx.Request.Path = p[idx..];
    else
    {
        idx = p.IndexOf("/js/", StringComparison.OrdinalIgnoreCase);
        if (idx > 0) ctx.Request.Path = p[idx..];
    }
    await next();
});
app.UseDefaultFiles();
app.UseStaticFiles();

const string SessionCookieName = "tb_session";

// Pomocná metoda pro autentizaci z cookie
Uzivatel? GetCurrentUser(HttpContext ctx, AppDatabase db, SecurityService security)
{
    if (!ctx.Request.Cookies.TryGetValue(SessionCookieName, out var token))
        return null;

    var userId = security.ValidateSessionToken(token);
    if (userId == null)
        return null;

    return db.Read(s => s.Uzivatele.FirstOrDefault(u => u.Id == userId.Value && u.Aktivni));
}

IResult? RequireRole(HttpContext ctx, AppDatabase db, SecurityService security, out Uzivatel? user, params UzivatelRole[] allowedRoles)
{
    user = GetCurrentUser(ctx, db, security);
    if (user == null)
        return Results.Json(new { error = "Pro tuto akci je nutné přihlášení." }, statusCode: 401);

    if (allowedRoles.Length > 0 && !allowedRoles.Contains(user.Role))
        return Results.Json(new { error = "Nemáte oprávnění provést tuto akci." }, statusCode: 403);

    return null;
}

static List<string> ParseHexColors(string? raw)
{
    if (string.IsNullOrWhiteSpace(raw))
        return new List<string>();

    return raw
        .Split(new[] { ',', ';', '\n', '\r', ' ' }, StringSplitOptions.RemoveEmptyEntries)
        .Select(s => s.Trim())
        .Where(s => !string.IsNullOrEmpty(s))
        .ToList();
}

static DateOnly? ParseDateOnly(string? raw)
{
    if (string.IsNullOrWhiteSpace(raw))
        return null;
    return DateOnly.TryParse(raw, out var d) ? d : null;
}

static object MapOrderSummary(DatabaseState s, Zakazka z, ClockService clock)
{
    var zakaznik = s.Zakaznici.First(c => c.Id == z.ZakaznikId);
    var designer = z.DesignerId.HasValue ? s.Uzivatele.FirstOrDefault(u => u.Id == z.DesignerId.Value) : null;
    var lastEvent = s.Udalosti.Where(e => e.ZakazkaId == z.Id).OrderByDescending(e => e.Cas).FirstOrDefault();
    var daysInState = lastEvent != null ? Math.Max(0, (int)Math.Floor((clock.UtcNow - lastEvent.Cas).TotalDays)) : 0;
    var warnings = s.ChybyKontroly.Where(c => c.ZakazkaId == z.Id && c.Pruchod == z.PocetValidaci && c.Zavaznost == ChybaZavaznost.UPOZORNENI).Select(c => c.Popis).ToList();
    var hasEmailError = s.Zpravy.Any(m => m.ZakazkaId == z.Id && m.Stav == ZpravaStav.CHYBA);

    return new
    {
        id = z.Id,
        cislo = z.Cislo,
        stav = z.Stav.ToString(),
        zakaznikJmeno = zakaznik.JmenoNazev,
        zakaznikEmail = zakaznik.Email,
        zakaznikId = zakaznik.Id,
        zakaznikAnonymizovano = zakaznik.Anonymizovano,
        typVozu = z.TypVozu,
        pozadovanyTermin = z.PozadovanyTermin,
        potvrzenyTermin = z.PotvrzenyTermin,
        cena = z.Cena,
        cenaText = z.Cena.HasValue ? OrderWorkflowService.FormatCzk(z.Cena.Value) : null,
        designerId = z.DesignerId,
        designerJmeno = designer?.Jmeno,
        pocetBezplatnychRevizi = z.PocetBezplatnychRevizi,
        pocetValidaci = z.PocetValidaci,
        dnuVStavu = daysInState,
        prijato = z.Prijato,
        ukonceno = z.Ukonceno,
        duvodUkonceni = z.DuvodUkonceni?.ToString(),
        upozorneni = warnings,
        chybaOdeslaniEmailu = hasEmailError
    };
}

// ============================================================
// AUTH ENDPOINTS (FR-26)
// ============================================================
app.MapPost("/api/auth/login", (HttpContext ctx, LoginDto dto, AppDatabase db, SecurityService security) =>
{
    var user = db.Read(s => s.Uzivatele.FirstOrDefault(u =>
        u.Aktivni && string.Equals(u.Email, dto.Email?.Trim(), StringComparison.OrdinalIgnoreCase)));

    if (user == null || !security.VerifyPassword(dto.Password ?? string.Empty, user.HesloHash))
        return Results.Json(new { error = "Neplatný e-mail nebo heslo." }, statusCode: 401);

    var expires = DateTime.UtcNow.AddHours(12);
    var token = security.CreateSessionToken(user.Id, expires);
    ctx.Response.Cookies.Append(SessionCookieName, token, new CookieOptions
    {
        HttpOnly = true,
        SameSite = SameSiteMode.Lax,
        Expires = expires,
        IsEssential = true
    });

    return Results.Ok(new
    {
        id = user.Id,
        jmeno = user.Jmeno,
        email = user.Email,
        role = user.Role.ToString()
    });
});

app.MapPost("/api/auth/logout", (HttpContext ctx) =>
{
    ctx.Response.Cookies.Delete(SessionCookieName);
    return Results.Ok(new { ok = true });
});

app.MapGet("/api/auth/me", (HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var user = GetCurrentUser(ctx, db, security);
    if (user == null)
        return Results.Ok(new { authenticated = false });

    return Results.Ok(new
    {
        authenticated = true,
        id = user.Id,
        jmeno = user.Jmeno,
        email = user.Email,
        role = user.Role.ToString()
    });
});

// ============================================================
// VEŘEJNÝ FORMULÁŘ POPTÁVKY (UC-01 / FR-01..FR-05)
// ============================================================
app.MapPost("/api/public/inquiries", async (HttpRequest req, FileStorageService storage, OrderWorkflowService workflow, ClockService clock) =>
{
    if (!req.HasFormContentType)
        return Results.BadRequest(new { error = "Očekává se multipart/form-data." });

    var form = await req.ReadFormAsync();
    var logaFiles = form.Files.GetFiles("loga");
    var refFiles = form.Files.GetFiles("reference");

    // NFR-11: Kontrola formátů a velikostí příloh ještě před uložením (AC-58)
    long totalSize = 0;
    foreach (var f in logaFiles.Concat(refFiles))
    {
        var check = FileStorageService.ValidateFile(f, previewOnly: false);
        if (!check.Ok)
            return Results.BadRequest(new { error = check.Error, field = "prilohy" });
        totalSize += f.Length;
    }

    if (totalSize > FileStorageService.MaxOrderSizeBytes)
        return Results.BadRequest(new { error = "Celková velikost příloh překračuje limit 100 MB na poptávku.", field = "prilohy" });

    var tempOrderId = Guid.NewGuid();
    var now = clock.UtcNow;
    var savedFiles = new List<Priloha>();
    foreach (var f in logaFiles)
        savedFiles.Add(await storage.SaveFileAsync(f, tempOrderId, PrilohaTyp.LOGO, "ZAKAZNIK", now));
    foreach (var f in refFiles)
        savedFiles.Add(await storage.SaveFileAsync(f, tempOrderId, PrilohaTyp.REFERENCE, "ZAKAZNIK", now));

    var zakazka = workflow.CreateInquiry(
        form["jmeno_nazev"].ToString(),
        form["email"].ToString(),
        form["adresa"].ToString(),
        form["ico"].ToString(),
        form["typ_vozu"].ToString(),
        ParseHexColors(form["hex_barvy"].ToString()),
        form["popis_stylu"].ToString(),
        ParseDateOnly(form["pozadovany_termin"].ToString()),
        savedFiles);

    return Results.Created($"/api/public/token/{zakazka.Token}", new
    {
        id = zakazka.Id,
        cislo = zakazka.Cislo,
        stav = zakazka.Stav.ToString(),
        token = zakazka.Token,
        doplneniOdkaz = zakazka.Stav == ZakazkaStav.CEKA_NA_DOPLNENI ? $"/doplneni/{zakazka.Token}" : null
    });
});

// ============================================================
// ZÁKAZNICKÉ TOKENOVÉ STRÁNKY (NFR-07: neplatný token -> 404)
// ============================================================
app.MapGet("/api/public/token/{token}", (string token, AppDatabase db) =>
{
    var data = db.Read(s =>
    {
        var z = s.Zakazky.FirstOrDefault(o => o.Token == token);
        if (z == null)
            return (object?)null;

        var c = s.Zakaznici.First(k => k.Id == z.ZakaznikId);
        var errors = s.ChybyKontroly
            .Where(e => e.ZakazkaId == z.Id && e.Pruchod == z.PocetValidaci && e.Zavaznost == ChybaZavaznost.CHYBA)
            .Select(e => new { pole = e.Pole, popis = e.Popis })
            .ToList();

        var latestKolo = s.KolaSchvalovani
            .Where(k => k.ZakazkaId == z.Id)
            .OrderByDescending(k => k.Poradi)
            .FirstOrDefault();

        var nahledy = latestKolo == null
            ? new List<object>()
            : s.Prilohy
                .Where(p => p.ZakazkaId == z.Id && p.Typ == PrilohaTyp.NAHLED && p.KoloId == latestKolo.Id)
                .Select(p => (object)new
                {
                    id = p.Id,
                    nazevSouboru = p.NazevSouboru,
                    url = $"/api/public/token/{token}/files/{p.Id}"
                })
                .ToList();

        var finalFiles = z.Stav == ZakazkaStav.DOKONCENA
            ? s.Prilohy
                .Where(p => p.ZakazkaId == z.Id && p.Typ == PrilohaTyp.FINALNI_SOUBOR)
                .Select(p => (object)new
                {
                    id = p.Id,
                    nazevSouboru = p.NazevSouboru,
                    velikostB = p.VelikostB,
                    url = $"/api/public/token/{token}/files/{p.Id}"
                })
                .ToList()
            : new List<object>();

        var nabidka = s.NabidkyRevizi
            .Where(n => n.ZakazkaId == z.Id)
            .OrderByDescending(n => n.Odeslano)
            .FirstOrDefault();

        var aktivniFaktura = s.Faktury
            .Where(f => f.ZakazkaId == z.Id && f.Stav is FakturaStav.VYSTAVENA or FakturaStav.PO_SPLATNOSTI)
            .OrderByDescending(f => f.VystavenoUtc)
            .FirstOrDefault();

        var limitRevizi = int.TryParse(s.Nastaveni.FirstOrDefault(n => n.Klic == "LIMIT_REVIZI")?.Hodnota, out var l) ? l : 2;

        return (object)new
        {
            cislo = z.Cislo,
            stav = z.Stav.ToString(),
            duvodUkonceni = z.DuvodUkonceni?.ToString(),
            zduvodneniOdmitnuti = z.ZduvodneniOdmitnuti,
            pocetBezplatnychRevizi = z.PocetBezplatnychRevizi,
            limitBezplatnychRevizi = limitRevizi,
            formData = new
            {
                jmenoNazev = c.JmenoNazev,
                email = c.Email,
                adresa = c.Adresa,
                ico = c.Ico,
                typVozu = z.TypVozu,
                hexBarvy = z.HexBarvy,
                popisStylu = z.PopisStylu,
                pozadovanyTermin = z.PozadovanyTermin,
                pocetLog = s.Prilohy.Count(p => p.ZakazkaId == z.Id && p.Typ == PrilohaTyp.LOGO),
                pocetReferenci = s.Prilohy.Count(p => p.ZakazkaId == z.Id && p.Typ == PrilohaTyp.REFERENCE)
            },
            chybyKontroly = errors,
            aktualniKolo = latestKolo == null ? null : new
            {
                id = latestKolo.Id,
                poradi = latestKolo.Poradi,
                odeslano = latestKolo.Odeslano,
                rozhodnuti = latestKolo.Rozhodnuti?.ToString(),
                pripominky = latestKolo.Pripominky,
                nahledy
            },
            nabidkaRevize = nabidka == null ? null : new
            {
                id = nabidka.Id,
                cena = nabidka.Cena,
                cenaText = OrderWorkflowService.FormatCzk(nabidka.Cena),
                odeslano = nabidka.Odeslano,
                rozhodnuti = nabidka.Rozhodnuti?.ToString()
            },
            aktivniFaktura = aktivniFaktura == null ? null : new
            {
                cislo = aktivniFaktura.Cislo,
                typ = aktivniFaktura.Typ.ToString(),
                castka = aktivniFaktura.Castka,
                castkaText = OrderWorkflowService.FormatCzk(aktivniFaktura.Castka),
                splatnost = aktivniFaktura.Splatnost,
                platebniOdkaz = aktivniFaktura.PlatebniOdkaz
            },
            finalniSoubory = finalFiles
        };
    });

    return data == null
        ? Results.Json(new { error = "Odkaz neexistuje nebo není platný." }, statusCode: 404)
        : Results.Ok(data);
});

app.MapPost("/api/public/token/{token}/supplement", async (
    string token,
    HttpRequest req,
    AppDatabase db,
    FileStorageService storage,
    OrderWorkflowService workflow,
    ClockService clock) =>
{
    var existing = db.Read(s => s.Zakazky.FirstOrDefault(z => z.Token == token));
    if (existing == null)
        return Results.Json(new { error = "Neplatný odkaz zakázky." }, statusCode: 404);

    if (!req.HasFormContentType)
        return Results.BadRequest(new { error = "Očekává se multipart/form-data." });

    var form = await req.ReadFormAsync();
    var logaFiles = form.Files.GetFiles("loga");
    var refFiles = form.Files.GetFiles("reference");

    long existingSize = db.Read(s => s.Prilohy.Where(p => p.ZakazkaId == existing.Id).Sum(p => p.VelikostB));
    long addedSize = 0;
    foreach (var f in logaFiles.Concat(refFiles))
    {
        var check = FileStorageService.ValidateFile(f, previewOnly: false);
        if (!check.Ok)
            return Results.BadRequest(new { error = check.Error });
        addedSize += f.Length;
    }

    if (existingSize + addedSize > FileStorageService.MaxOrderSizeBytes)
        return Results.BadRequest(new { error = "Celková velikost příloh překračuje limit 100 MB." });

    var now = clock.UtcNow;
    var savedFiles = new List<Priloha>();
    foreach (var f in logaFiles)
        savedFiles.Add(await storage.SaveFileAsync(f, existing.Id, PrilohaTyp.LOGO, "ZAKAZNIK", now));
    foreach (var f in refFiles)
        savedFiles.Add(await storage.SaveFileAsync(f, existing.Id, PrilohaTyp.REFERENCE, "ZAKAZNIK", now));

    var res = workflow.SubmitSupplement(
        token,
        form["jmeno_nazev"].ToString(),
        form["email"].ToString(),
        form["adresa"].ToString(),
        form["ico"].ToString(),
        form["typ_vozu"].ToString(),
        ParseHexColors(form["hex_barvy"].ToString()),
        form["popis_stylu"].ToString(),
        ParseDateOnly(form["pozadovany_termin"].ToString()),
        savedFiles);

    return res.Ok
        ? Results.Ok(new { cislo = res.Data!.Cislo, stav = res.Data.Stav.ToString(), pocetValidaci = res.Data.PocetValidaci })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/public/token/{token}/feedback", (string token, FeedbackDto dto, OrderWorkflowService workflow) =>
{
    if (!Enum.TryParse<KoloRozhodnuti>(dto.Rozhodnuti, true, out var rozhodnuti))
        return Results.BadRequest(new { error = "Zvolte platné rozhodnutí (SCHVALENO nebo PRIPOMINKY)." });

    var res = workflow.SubmitFeedback(token, rozhodnuti, dto.Pripominky);
    return res.Ok
        ? Results.Ok(new { cislo = res.Data!.Cislo, stav = res.Data.Stav.ToString(), pocetBezplatnychRevizi = res.Data.PocetBezplatnychRevizi })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/public/token/{token}/revision-decision", (string token, RevisionDecisionDto dto, OrderWorkflowService workflow) =>
{
    if (!Enum.TryParse<NabidkaRozhodnuti>(dto.Rozhodnuti, true, out var rozhodnuti))
        return Results.BadRequest(new { error = "Zvolte platné rozhodnutí (SOUHLAS nebo NESOUHLAS)." });

    var res = workflow.DecidePaidRevision(token, rozhodnuti);
    return res.Ok
        ? Results.Ok(new { cislo = res.Data!.Cislo, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapGet("/api/public/token/{token}/files/{fileId:guid}", (string token, Guid fileId, AppDatabase db, FileStorageService storage) =>
{
    var file = db.Read(s =>
    {
        var z = s.Zakazky.FirstOrDefault(o => o.Token == token);
        if (z == null)
            return null;
        return s.Prilohy.FirstOrDefault(p =>
            p.Id == fileId
            && p.ZakazkaId == z.Id
            && (p.Typ == PrilohaTyp.NAHLED || (p.Typ == PrilohaTyp.FINALNI_SOUBOR && z.Stav == ZakazkaStav.DOKONCENA)));
    });

    if (file == null)
        return Results.NotFound(new { error = "Soubor nenalezen nebo není přístupný." });

    var path = storage.GetAbsolutePath(file.Cesta);
    if (!File.Exists(path))
        return Results.NotFound(new { error = "Soubor na disku neexistuje." });

    return Results.File(path, FileStorageService.GetContentType(file.Format), file.NazevSouboru);
});

// ============================================================
// PLATEBNÍ BRÁNA (SIMULÁTOR CHECKOUT + WEBHOOK IF-02 / AUT-04)
// ============================================================
app.MapGet("/api/public/payment/{vs}", (string vs, AppDatabase db) =>
{
    var data = db.Read(s =>
    {
        var f = s.Faktury.FirstOrDefault(i => i.Cislo == vs);
        if (f == null) return (object?)null;
        var z = s.Zakazky.First(o => o.Id == f.ZakazkaId);
        return (object)new
        {
            vs = f.Cislo,
            typ = f.Typ.ToString(),
            zakazkaCislo = z.Cislo,
            castka = f.Castka,
            castkaText = OrderWorkflowService.FormatCzk(f.Castka),
            vystaveno = f.Vystaveno,
            splatnost = f.Splatnost,
            stav = f.Stav.ToString(),
            odberatelJmeno = f.OdberatelJmeno,
            odberatelAdresa = f.OdberatelAdresa,
            odberatelIco = f.OdberatelIco
        };
    });

    return data == null ? Results.NotFound(new { error = "Faktura nebyla nalezena." }) : Results.Ok(data);
});

app.MapPost("/api/public/payment/{vs}/pay", (string vs, PayInvoiceDto? dto, AppDatabase db, OrderWorkflowService workflow) =>
{
    var faktura = db.Read(s => s.Faktury.FirstOrDefault(i => i.Cislo == vs));
    if (faktura == null)
        return Results.NotFound(new { error = "Faktura nebyla nalezena." });

    var amount = dto?.Castka ?? faktura.Castka;
    var extId = $"GW-{vs}-{Guid.NewGuid():N}"[..24];
    var res = workflow.ProcessPaymentNotification(extId, vs, amount, "CZK", PlatbaZdroj.BRANA);
    return Results.Ok(new
    {
        platbaId = res.Data!.Id,
        stav = res.Data.Stav.ToString(),
        poznamka = res.Data.Poznamka
    });
});

app.MapPost("/api/webhooks/payment", async (HttpRequest req, PaymentGatewayService gateway, OrderWorkflowService workflow) =>
{
    using var reader = new StreamReader(req.Body, Encoding.UTF8);
    var rawBody = await reader.ReadToEndAsync();
    var signature = req.Headers["X-Webhook-Signature"].FirstOrDefault();

    // AUT-04: Neplatný podpis -> HTTP 401
    if (!gateway.VerifyWebhook(rawBody, signature))
        return Results.Json(new { error = "Neplatný HMAC podpis webhook notifikace." }, statusCode: 401);

    PaymentWebhookDto? payload;
    try
    {
        payload = JsonSerializer.Deserialize<PaymentWebhookDto>(rawBody, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
    }
    catch
    {
        return Results.BadRequest(new { error = "Neplatný formát JSON notifikace." });
    }

    if (payload == null)
        return Results.BadRequest(new { error = "Prázdná notifikace." });

    var res = workflow.ProcessPaymentNotification(
        payload.ExterniId ?? string.Empty,
        payload.Vs,
        payload.Castka,
        payload.Mena ?? "CZK",
        PlatbaZdroj.BRANA);

    return Results.Ok(new
    {
        id = res.Data!.Id,
        stav = res.Data.Stav.ToString(),
        fakturaId = res.Data.FakturaId,
        poznamka = res.Data.Poznamka
    });
});

// ============================================================
// INTERNÍ API PRO ZAKÁZKY A WORKFLOW (RBAC dle matice kap. 3)
// ============================================================
app.MapGet("/api/designers", (HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out _, UzivatelRole.MANAZER, UzivatelRole.MAJITEL, UzivatelRole.SPRAVCE);
    if (authErr != null) return authErr;

    var designers = db.Read(s => s.Uzivatele
        .Where(u => u.Role == UzivatelRole.DESIGNER && u.Aktivni)
        .Select(u => new { id = u.Id, jmeno = u.Jmeno, email = u.Email })
        .ToList());

    return Results.Ok(designers);
});

app.MapGet("/api/orders", (HttpContext ctx, string? stav, AppDatabase db, SecurityService security, ClockService clock) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER, UzivatelRole.DESIGNER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var list = db.Read(s =>
    {
        IEnumerable<Zakazka> q = s.Zakazky;
        if (user!.Role == UzivatelRole.DESIGNER)
            q = q.Where(z => z.DesignerId == user.Id);

        if (!string.IsNullOrWhiteSpace(stav) && Enum.TryParse<ZakazkaStav>(stav, true, out var filterStav))
            q = q.Where(z => z.Stav == filterStav);

        // FR-06: fronta K_TRIAZI seřazena dle požadovaného termínu
        q = stav?.Equals("K_TRIAZI", StringComparison.OrdinalIgnoreCase) == true
            ? q.OrderBy(z => z.PozadovanyTermin ?? DateOnly.MaxValue).ThenBy(z => z.Prijato)
            : q.OrderByDescending(z => z.Prijato);

        return q.Select(z => MapOrderSummary(s, z, clock)).ToList();
    });

    return Results.Ok(list);
});

app.MapGet("/api/orders/{id:guid}", (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, ClockService clock) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER, UzivatelRole.DESIGNER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var result = db.Read(s =>
    {
        var z = s.Zakazky.FirstOrDefault(o => o.Id == id);
        if (z == null) return (Status: 404, Data: (object?)null);
        if (user!.Role == UzivatelRole.DESIGNER && z.DesignerId != user.Id)
            return (Status: 403, Data: (object?)null);

        var c = s.Zakaznici.First(k => k.Id == z.ZakaznikId);
        var designer = z.DesignerId.HasValue ? s.Uzivatele.FirstOrDefault(u => u.Id == z.DesignerId.Value) : null;
        var userMap = s.Uzivatele.ToDictionary(u => u.Id.ToString(), u => $"{u.Jmeno} ({u.Role})");

        var prilohy = s.Prilohy.Where(p => p.ZakazkaId == z.Id).OrderBy(p => p.Nahrano).Select(p => new
        {
            id = p.Id,
            koloId = p.KoloId,
            typ = p.Typ.ToString(),
            nazevSouboru = p.NazevSouboru,
            format = p.Format,
            velikostB = p.VelikostB,
            jeVektor = p.JeVektor,
            nahral = p.Nahral,
            nahrano = p.Nahrano,
            downloadUrl = $"/api/orders/{z.Id}/files/{p.Id}"
        }).ToList();

        var chyby = s.ChybyKontroly.Where(e => e.ZakazkaId == z.Id).OrderByDescending(e => e.Pruchod).Select(e => new
        {
            pruchod = e.Pruchod,
            pole = e.Pole,
            zavaznost = e.Zavaznost.ToString(),
            popis = e.Popis
        }).ToList();

        var kola = s.KolaSchvalovani.Where(k => k.ZakazkaId == z.Id).OrderBy(k => k.Poradi).Select(k => new
        {
            id = k.Id,
            poradi = k.Poradi,
            odeslano = k.Odeslano,
            rozhodnuti = k.Rozhodnuti?.ToString(),
            pripominky = k.Pripominky,
            odpovedPrijata = k.OdpovedPrijata,
            typRevize = k.TypRevize?.ToString()
        }).ToList();

        var nabidky = s.NabidkyRevizi.Where(n => n.ZakazkaId == z.Id).OrderBy(n => n.Odeslano).Select(n => new
        {
            id = n.Id,
            koloId = n.KoloId,
            cena = n.Cena,
            cenaText = OrderWorkflowService.FormatCzk(n.Cena),
            odeslano = n.Odeslano,
            rozhodnuti = n.Rozhodnuti?.ToString(),
            rozhodnuto = n.Rozhodnuto
        }).ToList();

        var faktury = s.Faktury.Where(f => f.ZakazkaId == z.Id).OrderBy(f => f.VystavenoUtc).Select(f => new
        {
            id = f.Id,
            cislo = f.Cislo,
            typ = f.Typ.ToString(),
            castka = f.Castka,
            castkaText = OrderWorkflowService.FormatCzk(f.Castka),
            vystaveno = f.Vystaveno,
            splatnost = f.Splatnost,
            platebniOdkaz = f.PlatebniOdkaz,
            stav = f.Stav.ToString(),
            upominkaOdeslana = f.UpominkaOdeslana,
            uhrazeno = f.Uhrazeno,
            odberatelJmeno = f.OdberatelJmeno,
            odberatelEmail = f.OdberatelEmail
        }).ToList();

        var fakturaIds = s.Faktury.Where(f => f.ZakazkaId == z.Id).Select(f => f.Id).ToHashSet();
        var platby = s.Platby.Where(p => p.FakturaId.HasValue && fakturaIds.Contains(p.FakturaId.Value)).OrderBy(p => p.Prijato).Select(p => new
        {
            id = p.Id,
            fakturaId = p.FakturaId,
            externiId = p.ExterniId,
            vs = p.Vs,
            castka = p.Castka,
            castkaText = OrderWorkflowService.FormatCzk(p.Castka),
            prijato = p.Prijato,
            stav = p.Stav.ToString(),
            zdroj = p.Zdroj.ToString(),
            poznamka = p.Poznamka
        }).ToList();

        var zpravy = s.Zpravy.Where(m => m.ZakazkaId == z.Id).OrderByDescending(m => m.Vytvoreno).Select(m => new
        {
            id = m.Id,
            typ = m.Typ.ToString(),
            prijemce = m.Prijemce,
            predmet = m.Predmet,
            telo = m.Telo,
            odkaz = m.Odkaz,
            vytvoreno = m.Vytvoreno,
            odeslano = m.Odeslano,
            pokusy = m.Pokusy,
            stav = m.Stav.ToString(),
            posledniChyba = m.PosledniChyba
        }).ToList();

        var udalosti = s.Udalosti.Where(u => u.ZakazkaId == z.Id).OrderBy(u => u.Cas).Select(u => new
        {
            id = u.Id,
            zeStavu = u.ZeStavu?.ToString(),
            doStavu = u.DoStavu.ToString(),
            cas = u.Cas,
            puvodce = userMap.TryGetValue(u.Puvodce, out var label) ? label : u.Puvodce,
            poznamka = u.Poznamka
        }).ToList();

        var lastEvent = s.Udalosti.Where(e => e.ZakazkaId == z.Id).OrderByDescending(e => e.Cas).FirstOrDefault();
        var limitRevizi = int.TryParse(s.Nastaveni.FirstOrDefault(n => n.Klic == "LIMIT_REVIZI")?.Hodnota, out var l) ? l : 2;

        return (Status: 200, Data: (object)new
        {
            id = z.Id,
            cislo = z.Cislo,
            stav = z.Stav.ToString(),
            token = z.Token,
            zakaznik = new
            {
                id = c.Id,
                jmenoNazev = c.JmenoNazev,
                email = c.Email,
                adresa = c.Adresa,
                ico = c.Ico,
                anonymizovano = c.Anonymizovano
            },
            typVozu = z.TypVozu,
            hexBarvy = z.HexBarvy,
            popisStylu = z.PopisStylu,
            pozadovanyTermin = z.PozadovanyTermin,
            rozsah = z.Rozsah,
            potvrzenyTermin = z.PotvrzenyTermin,
            kapacitaPoznamka = z.KapacitaPoznamka,
            cena = z.Cena,
            cenaText = z.Cena.HasValue ? OrderWorkflowService.FormatCzk(z.Cena.Value) : null,
            designerId = z.DesignerId,
            designerJmeno = designer?.Jmeno,
            pocetBezplatnychRevizi = z.PocetBezplatnychRevizi,
            limitBezplatnychRevizi = limitRevizi,
            pocetValidaci = z.PocetValidaci,
            duvodUkonceni = z.DuvodUkonceni?.ToString(),
            zduvodneniOdmitnuti = z.ZduvodneniOdmitnuti,
            interniPoznamka = z.InterniPoznamka,
            souboryZkontrolovany = z.SouboryZkontrolovany,
            prijato = z.Prijato,
            ukonceno = z.Ukonceno,
            dnuVStavu = lastEvent != null ? Math.Max(0, (int)Math.Floor((clock.UtcNow - lastEvent.Cas).TotalDays)) : 0,
            prilohy,
            chybyKontroly = chyby,
            kolaSchvalovani = kola,
            nabidkyRevizi = nabidky,
            faktury,
            platby,
            zpravy,
            udalosti
        });
    });

    if (result.Status == 404) return Results.NotFound(new { error = "Zakázka nenalezena." });
    if (result.Status == 403) return Results.Json(new { error = "Nemáte přístup k této zakázce." }, statusCode: 403);
    return Results.Ok(result.Data);
});

app.MapGet("/api/orders/{id:guid}/files/{fileId:guid}", (Guid id, Guid fileId, HttpContext ctx, AppDatabase db, SecurityService security, FileStorageService storage) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER, UzivatelRole.DESIGNER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var file = db.Read(s =>
    {
        var z = s.Zakazky.FirstOrDefault(o => o.Id == id);
        if (z == null) return null;
        if (user!.Role == UzivatelRole.DESIGNER && z.DesignerId != user.Id) return null;
        return s.Prilohy.FirstOrDefault(p => p.Id == fileId && p.ZakazkaId == id);
    });

    if (file == null) return Results.NotFound(new { error = "Soubor nenalezen." });
    var path = storage.GetAbsolutePath(file.Cesta);
    if (!File.Exists(path)) return Results.NotFound(new { error = "Soubor na disku neexistuje." });

    return Results.File(path, FileStorageService.GetContentType(file.Format), file.NazevSouboru);
});

// UC-02: Triáž (pouze MANAZER)
app.MapPost("/api/orders/{id:guid}/triage/accept", (Guid id, TriageAcceptDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.AcceptTriage(id, user!, dto.Rozsah ?? string.Empty, dto.PotvrzenyTermin, dto.KapacitaPoznamka, dto.Cena, dto.DesignerId);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/orders/{id:guid}/triage/reject", (Guid id, TriageRejectDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.RejectTriage(id, user!, dto.Zduvodneni ?? string.Empty);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

// UC-03 / UC-05: Nahrání 3D náhledu (pouze DESIGNER)
app.MapPost("/api/orders/{id:guid}/preview", async (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, FileStorageService storage, OrderWorkflowService workflow, ClockService clock) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.DESIGNER);
    if (authErr != null) return authErr;

    if (!ctx.Request.HasFormContentType)
        return Results.BadRequest(new { error = "Očekává se multipart/form-data." });

    IFormCollection form;
    try
    {
        form = await ctx.Request.ReadFormAsync();
    }
    catch (InvalidDataException)
    {
        return Results.BadRequest(new { error = "Nahrajte alespoň 1 obrázek 3D náhledu (PNG/JPG)." });
    }
    var files = form.Files.GetFiles("nahledy");
    if (files.Count == 0 && form.Files.Count > 0)
        files = form.Files.ToList();

    foreach (var f in files)
    {
        var check = FileStorageService.ValidateFile(f, previewOnly: true);
        if (!check.Ok)
            return Results.BadRequest(new { error = check.Error });
    }

    var now = clock.UtcNow;
    var saved = new List<Priloha>();
    foreach (var f in files)
        saved.Add(await storage.SaveFileAsync(f, id, PrilohaTyp.NAHLED, user!.Id.ToString(), now));

    var res = workflow.MarkPreviewReady(id, user!, saved);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/orders/{id:guid}/preview/return", (Guid id, NoteDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.ReturnPreviewToDesigner(id, user!, dto.Poznamka ?? string.Empty);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/orders/{id:guid}/preview/send", (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.SendPreviewToCustomer(id, user!);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

// UC-05 A1: Interní dotaz / poznámka
app.MapPost("/api/orders/{id:guid}/note", (Guid id, NoteDto dto, HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.DESIGNER, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var updated = db.Write(s =>
    {
        var z = s.Zakazky.FirstOrDefault(o => o.Id == id);
        if (z == null) return false;
        if (user!.Role == UzivatelRole.DESIGNER && z.DesignerId != user.Id) return false;
        z.InterniPoznamka = $"{user!.Jmeno}: {dto.Poznamka?.Trim()}";
        return true;
    });

    return updated ? Results.Ok(new { ok = true }) : Results.NotFound(new { error = "Zakázka nenalezena." });
});

// UC-06: Nabídka placené revize (pouze MANAZER)
app.MapPost("/api/orders/{id:guid}/paid-revision/offer", (Guid id, PaidRevisionOfferDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.OfferPaidRevision(id, user!, dto.Cena);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

// UC-08: Export a kontrola finálních souborů (pouze DESIGNER, blokováno před platbou -> 409)
app.MapPost("/api/orders/{id:guid}/final-export", async (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, FileStorageService storage, OrderWorkflowService workflow, ClockService clock) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.DESIGNER);
    if (authErr != null) return authErr;

    // Rychlá kontrola stavu ještě před ukládáním souborů (AC-39 -> 409)
    var currentOrder = db.Read(s => s.Zakazky.FirstOrDefault(o => o.Id == id));
    if (currentOrder == null)
        return Results.NotFound(new { error = "Zakázka nenalezena." });
    if (currentOrder.DesignerId != user!.Id)
        return Results.Json(new { error = "Zakázka není přidělena tomuto designerovi." }, statusCode: 403);
    if (currentOrder.Stav != ZakazkaStav.K_EXPORTU)
        return Results.Json(new { error = "Export finálních souborů je dostupný až po potvrzení platby (stav K_EXPORTU)." }, statusCode: 409);

    if (!ctx.Request.HasFormContentType)
        return Results.BadRequest(new { error = "Očekává se multipart/form-data." });

    IFormCollection form;
    try
    {
        form = await ctx.Request.ReadFormAsync();
    }
    catch (InvalidDataException)
    {
        return Results.BadRequest(new { error = "Nahrajte alespoň 1 finální soubor." });
    }
    var files = form.Files.GetFiles("soubory");
    if (files.Count == 0 && form.Files.Count > 0)
        files = form.Files.ToList();

    foreach (var f in files)
    {
        var check = FileStorageService.ValidateFile(f, previewOnly: false);
        if (!check.Ok)
            return Results.BadRequest(new { error = check.Error });
    }

    var checkedFlag = string.Equals(form["soubory_zkontrolovany"].ToString(), "true", StringComparison.OrdinalIgnoreCase);

    var now = clock.UtcNow;
    var saved = new List<Priloha>();
    foreach (var f in files)
        saved.Add(await storage.SaveFileAsync(f, id, PrilohaTyp.FINALNI_SOUBOR, user.Id.ToString(), now));

    var res = workflow.CompleteFinalExport(id, user, saved, checkedFlag);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/orders/{id:guid}/final-export/return", (Guid id, NoteDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.ReturnExportToDesigner(id, user!, dto.Poznamka ?? string.Empty);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapPost("/api/orders/{id:guid}/deliver", (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER);
    if (authErr != null) return authErr;

    var res = workflow.DeliverFinalFiles(id, user!);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

// ============================================================
// PLATBY, METRIKY, GDPR, NASTAVENÍ, UŽIVATELÉ (FR-18, FR-25..27, NFR-08)
// ============================================================
app.MapGet("/api/payments/unmatched", (HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out _, UzivatelRole.MANAZER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var data = db.Read(s => new
    {
        nesparovane = s.Platby.Where(p => p.Stav == PlatbaStav.NESPAROVANA).OrderByDescending(p => p.Prijato).Select(p => new
        {
            id = p.Id,
            externiId = p.ExterniId,
            vs = p.Vs,
            castka = p.Castka,
            castkaText = OrderWorkflowService.FormatCzk(p.Castka),
            prijato = p.Prijato,
            zdroj = p.Zdroj.ToString(),
            poznamka = p.Poznamka
        }).ToList(),
        neuhrazeneFaktury = s.Faktury
            .Where(f => f.Stav is FakturaStav.VYSTAVENA or FakturaStav.PO_SPLATNOSTI)
            .OrderBy(f => f.Splatnost)
            .Select(f =>
            {
                var z = s.Zakazky.First(o => o.Id == f.ZakazkaId);
                return new
                {
                    id = f.Id,
                    cislo = f.Cislo,
                    typ = f.Typ.ToString(),
                    zakazkaCislo = z.Cislo,
                    castka = f.Castka,
                    castkaText = OrderWorkflowService.FormatCzk(f.Castka),
                    splatnost = f.Splatnost,
                    stav = f.Stav.ToString()
                };
            }).ToList()
    });

    return Results.Ok(data);
});

app.MapPost("/api/invoices/{id:guid}/confirm-payment", (Guid id, ManualPaymentDto dto, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MANAZER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var res = workflow.ConfirmPaymentManually(id, user!, dto.Poznamka ?? string.Empty, dto.NesparovanaPlatbaId);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, stav = res.Data.Stav.ToString() })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapGet("/api/metrics", (HttpContext ctx, string? od, string? @do, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out _, UzivatelRole.MANAZER, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var metrics = workflow.ComputeMetrics(ParseDateOnly(od), ParseDateOnly(@do));
    return Results.Ok(metrics);
});

app.MapPost("/api/customers/{id:guid}/anonymize", (Guid id, HttpContext ctx, AppDatabase db, SecurityService security, OrderWorkflowService workflow) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var res = workflow.AnonymizeCustomer(id, user!);
    return res.Ok
        ? Results.Ok(new { id = res.Data!.Id, anonymizovano = res.Data.Anonymizovano })
        : Results.Json(new { error = res.Error }, statusCode: res.StatusCode);
});

app.MapGet("/api/settings", (HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.SPRAVCE, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var settings = db.Read(s => s.Nastaveni.Select(n => new
    {
        klic = n.Klic,
        hodnota = n.Hodnota,
        zmeneno = n.Zmeneno
    }).ToList());

    return Results.Ok(new { readOnly = user!.Role != UzivatelRole.SPRAVCE, items = settings });
});

app.MapPut("/api/settings", (Dictionary<string, string> updates, HttpContext ctx, AppDatabase db, SecurityService security, ClockService clock) =>
{
    var authErr = RequireRole(ctx, db, security, out var user, UzivatelRole.SPRAVCE);
    if (authErr != null) return authErr;

    var numericKeys = new HashSet<string> { "LIMIT_REVIZI", "SPLATNOST_DNI", "LHUTA_PO_UPOMINCE_DNI", "LHUTA_DOPLATEK_DNI" };
    foreach (var kv in updates)
    {
        if (numericKeys.Contains(kv.Key) && (!int.TryParse(kv.Value, out var v) || v < 1 || v > 365))
            return Results.BadRequest(new { error = $"Nastavení {kv.Key} musí být celé číslo 1 až 365." });
    }

    db.Write(s =>
    {
        var now = clock.UtcNow;
        foreach (var kv in updates)
        {
            var item = s.Nastaveni.FirstOrDefault(n => n.Klic == kv.Key);
            if (item == null)
            {
                s.Nastaveni.Add(new Nastaveni { Klic = kv.Key, Hodnota = kv.Value, Zmenil = user!.Id, Zmeneno = now });
            }
            else
            {
                item.Hodnota = kv.Value;
                item.Zmenil = user!.Id;
                item.Zmeneno = now;
            }
        }
    });

    return Results.Ok(new { ok = true });
});

app.MapGet("/api/users", (HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out _, UzivatelRole.SPRAVCE, UzivatelRole.MAJITEL);
    if (authErr != null) return authErr;

    var users = db.Read(s => s.Uzivatele.Select(u => new
    {
        id = u.Id,
        jmeno = u.Jmeno,
        email = u.Email,
        role = u.Role.ToString(),
        aktivni = u.Aktivni
    }).ToList());

    return Results.Ok(users);
});

app.MapPost("/api/users", (CreateUserDto dto, HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out _, UzivatelRole.SPRAVCE);
    if (authErr != null) return authErr;

    if (string.IsNullOrWhiteSpace(dto.Jmeno) || string.IsNullOrWhiteSpace(dto.Email) || string.IsNullOrWhiteSpace(dto.Heslo) || dto.Heslo.Length < 6)
        return Results.BadRequest(new { error = "Vyplňte jméno, e-mail a heslo (min. 6 znaků)." });

    if (!Enum.TryParse<UzivatelRole>(dto.Role, true, out var role))
        return Results.BadRequest(new { error = "Neplatná role." });

    var created = db.Write(s =>
    {
        if (s.Uzivatele.Any(u => string.Equals(u.Email, dto.Email.Trim(), StringComparison.OrdinalIgnoreCase)))
            return (Uzivatel?)null;

        var u = new Uzivatel
        {
            Id = Guid.NewGuid(),
            Jmeno = dto.Jmeno.Trim(),
            Email = dto.Email.Trim(),
            HesloHash = security.HashPassword(dto.Heslo),
            Role = role,
            Aktivni = true
        };
        s.Uzivatele.Add(u);
        return u;
    });

    if (created == null)
        return Results.Conflict(new { error = "Uživatel s tímto e-mailem již existuje." });

    return Results.Created($"/api/users/{created.Id}", new { id = created.Id, jmeno = created.Jmeno, email = created.Email, role = created.Role.ToString(), aktivni = created.Aktivni });
});

app.MapPatch("/api/users/{id:guid}/toggle", (Guid id, HttpContext ctx, AppDatabase db, SecurityService security) =>
{
    var authErr = RequireRole(ctx, db, security, out var actor, UzivatelRole.SPRAVCE);
    if (authErr != null) return authErr;

    if (actor!.Id == id)
        return Results.BadRequest(new { error = "Nelze deaktivovat vlastní účet." });

    var result = db.Write(s =>
    {
        var u = s.Uzivatele.FirstOrDefault(x => x.Id == id);
        if (u == null) return (bool?)null;
        u.Aktivni = !u.Aktivni;
        return u.Aktivni;
    });

    return result == null ? Results.NotFound() : Results.Ok(new { aktivni = result.Value });
});

// ============================================================
// PROTOTYPOVÝ SIMULÁTOR (IF-01, IF-02, IF-04 – pro snadné ověření Ú6)
// ============================================================
app.MapGet("/api/simulator/state", (AppDatabase db, ClockService clock, EmailService email, PaymentGatewayService gw) =>
{
    var data = db.Read(s => new
    {
        virtualNow = clock.UtcNow,
        offsetHours = Math.Round(clock.Offset.TotalHours, 2),
        emailOutage = email.SimulateOutage,
        paymentOutage = gw.SimulateOutage,
        emails = s.Zpravy.OrderByDescending(m => m.Vytvoreno).Take(60).Select(m =>
        {
            var z = s.Zakazky.FirstOrDefault(o => o.Id == m.ZakazkaId);
            return new
            {
                id = m.Id,
                zakazkaCislo = z?.Cislo,
                typ = m.Typ.ToString(),
                prijemce = m.Prijemce,
                predmet = m.Predmet,
                telo = m.Telo,
                odkaz = m.Odkaz,
                vytvoreno = m.Vytvoreno,
                odeslano = m.Odeslano,
                pokusy = m.Pokusy,
                stav = m.Stav.ToString(),
                posledniChyba = m.PosledniChyba
            };
        }).ToList(),
        invoices = s.Faktury.OrderByDescending(f => f.VystavenoUtc).Take(30).Select(f =>
        {
            var z = s.Zakazky.FirstOrDefault(o => o.Id == f.ZakazkaId);
            return new
            {
                id = f.Id,
                cislo = f.Cislo,
                typ = f.Typ.ToString(),
                zakazkaCislo = z?.Cislo,
                castka = f.Castka,
                castkaText = OrderWorkflowService.FormatCzk(f.Castka),
                splatnost = f.Splatnost,
                stav = f.Stav.ToString(),
                platebniOdkaz = f.PlatebniOdkaz
            };
        }).ToList()
    });
    return Results.Ok(data);
});

app.MapPost("/api/simulator/clock/advance", (ClockAdvanceDto dto, ClockService clock, OrderWorkflowService workflow) =>
{
    var delta = TimeSpan.FromDays(dto.Days) + TimeSpan.FromHours(dto.Hours);
    var now = clock.Advance(delta);
    var actions = workflow.EvaluateTimers();
    return Results.Ok(new { virtualNow = now, offsetHours = Math.Round(clock.Offset.TotalHours, 2), timerActions = actions });
});

app.MapPost("/api/simulator/clock/reset", (ClockService clock) =>
{
    var now = clock.Reset();
    return Results.Ok(new { virtualNow = now, offsetHours = 0 });
});

app.MapPost("/api/simulator/timers/run", (OrderWorkflowService workflow) =>
{
    var actions = workflow.EvaluateTimers();
    return Results.Ok(new { timerActions = actions });
});

app.MapPost("/api/simulator/outage", (OutageDto dto, EmailService email, PaymentGatewayService gw) =>
{
    if (dto.EmailOutage.HasValue) email.SimulateOutage = dto.EmailOutage.Value;
    if (dto.PaymentOutage.HasValue) gw.SimulateOutage = dto.PaymentOutage.Value;
    return Results.Ok(new { emailOutage = email.SimulateOutage, paymentOutage = gw.SimulateOutage });
});

app.MapPost("/api/simulator/webhook-test", (WebhookTestDto dto, PaymentGatewayService gw, OrderWorkflowService workflow) =>
{
    var payloadJson = JsonSerializer.Serialize(new
    {
        externiId = string.IsNullOrWhiteSpace(dto.ExterniId) ? $"SIM-{Guid.NewGuid():N}"[..16] : dto.ExterniId,
        vs = dto.Vs,
        castka = dto.Castka,
        mena = "CZK"
    });
    var sig = dto.InvalidSignature ? "invalid-hmac-signature" : gw.SignWebhookPayload(payloadJson);

    if (!gw.VerifyWebhook(payloadJson, sig))
        return Results.Json(new { error = "Webhook odmítnut: Neplatný HMAC podpis (HTTP 401)." }, statusCode: 401);

    var parsed = JsonSerializer.Deserialize<PaymentWebhookDto>(payloadJson, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
    var res = workflow.ProcessPaymentNotification(parsed.ExterniId!, parsed.Vs, parsed.Castka, parsed.Mena ?? "CZK", PlatbaZdroj.BRANA);
    return Results.Ok(new
    {
        platbaId = res.Data!.Id,
        stav = res.Data.Stav.ToString(),
        poznamka = res.Data.Poznamka
    });
});

app.MapPost("/api/simulator/reset-db", (AppDatabase db, ClockService clock, EmailService email, PaymentGatewayService gw) =>
{
    clock.Reset();
    email.SimulateOutage = false;
    gw.SimulateOutage = false;
    db.ResetToSeed();
    return Results.Ok(new { ok = true });
});

// SPA fallback pro tokenové zákaznické URL (/doplneni/*, /zpetna-vazba/*, /rozhodnuti-revize/*, /stazeni/*, /platba/*)
app.MapFallbackToFile("index.html");

app.Run();

// ============================================================
// IF-04: Periodický plánovač úloh (časovače splatnosti a upomínek)
// ============================================================
public sealed class TimerSchedulerHostedService : BackgroundService
{
    private readonly OrderWorkflowService _workflow;

    public TimerSchedulerHostedService(OrderWorkflowService workflow)
    {
        _workflow = workflow;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        while (!stoppingToken.IsCancellationRequested && await timer.WaitForNextTickAsync(stoppingToken))
        {
            try
            {
                _workflow.EvaluateTimers();
            }
            catch
            {
                // V prototypu tiše pokračuje
            }
        }
    }
}

// ============================================================
// Request DTOs
// ============================================================
public sealed record LoginDto(string? Email, string? Password);
public sealed record TriageAcceptDto(string? Rozsah, DateOnly? PotvrzenyTermin, string? KapacitaPoznamka, decimal? Cena, Guid? DesignerId);
public sealed record TriageRejectDto(string? Zduvodneni);
public sealed record NoteDto(string? Poznamka);
public sealed record FeedbackDto(string? Rozhodnuti, List<string>? Pripominky);
public sealed record PaidRevisionOfferDto(decimal? Cena);
public sealed record RevisionDecisionDto(string? Rozhodnuti);
public sealed record PayInvoiceDto(decimal? Castka);
public sealed record PaymentWebhookDto(string? ExterniId, string? Vs, decimal Castka, string? Mena);
public sealed record ManualPaymentDto(string? Poznamka, Guid? NesparovanaPlatbaId);
public sealed record CreateUserDto(string? Jmeno, string? Email, string? Heslo, string? Role);
public sealed record ClockAdvanceDto(int Days, int Hours);
public sealed record OutageDto(bool? EmailOutage, bool? PaymentOutage);
public sealed record WebhookTestDto(string? ExterniId, string? Vs, decimal Castka, bool InvalidSignature);
