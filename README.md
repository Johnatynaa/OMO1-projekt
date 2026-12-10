# OMO1-projekt – Teriyaki Boyz (Custom Livery Studio)

Tento projekt je čistě fiktivní univerzitní projekt v rámci předmětu **OMO1** na **Univerzitě Hradec Králové (UHK)** (autoři: *Marek Bulíček, Jakub Plecháč*). Repozitář je veřejný, vše je smyšlené a případná podobnost je čistě náhodná.

Repozitář obsahuje kompletní procesní a analytickou dokumentaci (Ú1–Ú5), spustitelný webový prototyp cílové aplikace podle analytického zadání Ú5 (**Ú6**) a krátký protokol ověření.

---

## Živé demo (GitHub Pages)

Aplikace je automaticky nasazována na GitHub Pages přes GitHub Actions ([deploy-pages.yml](.github/workflows/deploy-pages.yml)):
- **URL:** https://johnatynaa.github.io/OMO1-projekt/

> Na GitHub Pages (statický hosting bez serveru) se frontend automaticky přepne do prohlížečového simulačního režimu (`localStorage`), který pokrývá celý TO-BE proces, 4 role, validaci, revize, fakturaci, simulátor e-mailů/plateb/času, metriky i GDPR. Pro spuštění plného ASP.NET Core backendu použijte `dotnet run` níže.

---

## Rychlé spuštění prototypu lokálně (ASP.NET Core backend)

### Požadavky
- **.NET SDK 8.0 nebo novější** (ověřeno na .NET 8 / 9 / 10 / 11; aplikace nevyžaduje žádné externí NuGet balíčky ani instalaci databázového serveru).

### Spuštění jedním příkazem
```bash
dotnet run --project src/TeriyakiBoyz.App/TeriyakiBoyz.App.csproj
```
Aplikace se spustí na adrese vypsané v konzoli (typicky `http://localhost:5000` nebo port z výstupu Kestrel). Otevřete ji v prohlížeči.

> Pro deterministický port lze spustit např.:
> ```bash
> dotnet run --project src/TeriyakiBoyz.App/TeriyakiBoyz.App.csproj --urls http://localhost:5088
> ```

---

## Demo účty (interní portál – záložka *Interní portál*)

| Role | E-mail | Heslo | Oprávnění v procesu |
| :--- | :--- | :--- | :--- |
| **Manažer** | `manazer@teriyakiboyz.cz` | `manazer123` | Triáž, odmítnutí, odeslání náhledu, nabídka placené revize, předání finálních souborů, přehled, nespárované platby, metriky |
| **Grafický designer** | `designer@teriyakiboyz.cz` | `designer123` | Přidělené zakázky, brief a přílohy, nahrání 3D náhledu, zapracování připomínek, finální export (až po platbě) |
| **Grafický designer 2** | `designer2@teriyakiboyz.cz` | `designer123` | Druhý designer pro testování přidělování zakázek |
| **Majitel** | `majitel@teriyakiboyz.cz` | `majitel123` | Přehled všech zakázek, auditní historie, report 4 metrik TO-BE, ruční potvrzení platby, GDPR anonymizace, čtení nastavení |
| **Správce systému** | `spravce@teriyakiboyz.cz` | `spravce123` | Konfigurace pravidel procesu (limit revizí, lhůty, šablony e-mailů), správa interních uživatelů |

Zákazník nemá uživatelský účet (`P-05`, `NFR-07`) — s procesem komunikuje přes veřejný poptávkový formulář a unikátní tokenové odkazy doručené do simulované e-mailové schránky.

---

## Pokrytí zadání Ú5 a TO-BE procesu

Prototyp implementuje všechny požadavky v prioritě **Must, Should i Could** (`FR-01` až `FR-27`, `NFR-01` až `NFR-14`, `UC-01` až `UC-09`, všech **17 stavů** zakázky, všech **12 entit** datového modelu a všech **7 automatických kroků** `AUT-01` až `AUT-07`):

- **Veřejná poptávka (`UC-01`):** online formulář s 10 poli, validací příloh (`NFR-11`), automatickou kontrolou `AUT-01` (`Validate_Form`), upozorněním na rastrové logo, automatickou výzvou k doplnění `AUT-02` a doplněním přes `/doplneni/{token}`.
- **Triáž (`UC-02`):** fronta `K_TRIAZI` řazená dle termínu, přijetí s cenou a přidělením designera nebo zdůvodněné odmítnutí (min. 20 znaků).
- **Návrh, schvalování a limit revizí (`UC-03`–`UC-06`):** nahrávání 3D náhledů, strukturovaná konsolidovaná zpětná vazba (`/zpetna-vazba/{token}`, 1× za kolo), hlídání konfigurovatelného limitu **2 bezplatných revizí**, nabídka placené revize (`/rozhodnuti-revize/{token}`) a doplatková faktura (`AUT-07`, lhůta 7 dní).
- **Fakturace, platby, upomínky a rušení (`UC-07`):** automatické vystavení faktury (`AUT-03`, splatnost 7 dní), platební brána (`/platba/{vs}`) a HMAC-podepsaný webhook (`AUT-04`), přehled nespárovaných plateb a ruční potvrzení, automatická upomínka (`AUT-05`, +3 dny) a automatické zrušení (`AUT-06`).
- **Export a předání (`UC-08`):** finální export striktně blokován před zaplacením (`HTTP 409`, respektuje `FR-29` Won't), povinná kontrola souborů, odeslání a stažení přes `/stazeni/{token}`.
- **Audit, metriky, GDPR a konfigurace (`UC-09`):** záznam každé změny stavu (`Událost`), report 4 metrik TO-BE, GDPR anonymizace zákazníka při zachování faktur (`NFR-08`) a runtime konfigurace pravidel (`FR-27`, `NFR-14`).
- **Vestavěný Simulátor (`IF-01`, `IF-02`, `IF-04`):** testovací e-mailová schránka s přímými odkazy, přepínač výpadků pro test `NFR-09`, simulátor HMAC platebních webhooků a virtuální posun času pro okamžité ověření lhůt `P7D` a `P3D`.

Požadavky označené v Ú5 jako **Won't** (`FR-28` automatické rušení při nedoplnění podkladů a `FR-29` paralelní příprava exportu před úhradou) nejsou záměrně implementovány.

---

## Struktura repozitáře

- `Docs/` – procesní a analytická dokumentace (Ú1–Ú5) a **protokol ověření Ú6** ([OMO1_U6_Protokol_overeni_Teriyaki_Boyz.pdf](Docs/OMO1_U6_Protokol_overeni_Teriyaki_Boyz.pdf)).
- `src/TeriyakiBoyz.App/` – zdrojové kódy ASP.NET Core aplikace (Minimal API, modely, workflow, simulátor, responzivní SPA).
- `tests/verify_ac.ps1` – automatizovaná integrační testovací sada ověřující happy path, výjimky a klíčová akceptační kritéria Ú5.

### Spuštění automatických testů
Při běžící aplikaci na `http://localhost:5088`:
```powershell
powershell -ExecutionPolicy Bypass -File .\tests\verify_ac.ps1 -BaseUrl "http://127.0.0.1:5088"
```
