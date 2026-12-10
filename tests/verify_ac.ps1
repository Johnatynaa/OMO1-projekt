param(
    [string]$BaseUrl = "http://127.0.0.1:5088"
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http

$passed = 0
$failed = 0
$results = @()

function Assert-True($name, [bool]$condition, $detail = "") {
    if ($condition) {
        $script:passed++
        $script:results += "[PASS] $name"
        Write-Host "[PASS] $name" -ForegroundColor Green
    } else {
        $script:failed++
        $script:results += "[FAIL] $name :: $detail"
        Write-Host "[FAIL] $name :: $detail" -ForegroundColor Red
    }
}

function New-HttpClientWithCookies() {
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseCookies = $true
    $handler.CookieContainer = New-Object System.Net.CookieContainer
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.BaseAddress = New-Object System.Uri($BaseUrl)
    return $client
}

function Invoke-Json($client, $method, $path, $bodyObj = $null) {
    $req = New-Object System.Net.Http.HttpRequestMessage($method, $path)
    if ($null -ne $bodyObj) {
        $json = $bodyObj | ConvertTo-Json -Depth 10 -Compress
        $req.Content = New-Object System.Net.Http.StringContent($json, [System.Text.Encoding]::UTF8, "application/json")
    }
    $resp = $client.SendAsync($req).GetAwaiter().GetResult()
    $txt = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    if ($txt) {
        try { $parsed = $txt | ConvertFrom-Json } catch { $parsed = $txt }
    }
    return [pscustomobject]@{ Status = [int]$resp.StatusCode; Data = $parsed; Raw = $txt }
}

function Invoke-Multipart($client, $path, $fields, $files) {
    $mp = New-Object System.Net.Http.MultipartFormDataContent
    foreach ($k in $fields.Keys) {
        $mp.Add((New-Object System.Net.Http.StringContent([string]$fields[$k], [System.Text.Encoding]::UTF8)), $k)
    }
    foreach ($f in $files) {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($f.Content)
        $fc = New-Object System.Net.Http.ByteArrayContent(,$bytes)
        $mp.Add($fc, $f.Field, $f.FileName)
    }
    $resp = $client.PostAsync($path, $mp).GetAwaiter().GetResult()
    $txt = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    if ($txt) {
        try { $parsed = $txt | ConvertFrom-Json } catch { $parsed = $txt }
    }
    return [pscustomobject]@{ Status = [int]$resp.StatusCode; Data = $parsed; Raw = $txt }
}

$anon = New-HttpClientWithCookies
$mgr = New-HttpClientWithCookies
$des = New-HttpClientWithCookies
$own = New-HttpClientWithCookies
$adm = New-HttpClientWithCookies

# Reset DB
$r = Invoke-Json $anon "POST" "/api/simulator/reset-db"
Assert-True "Reset demo databáze" ($r.Status -eq 200)

# Login all 4 roles
Assert-True "Přihlášení Manažer (FR-26)" ((Invoke-Json $mgr "POST" "/api/auth/login" @{ email="manazer@teriyakiboyz.cz"; password="manazer123" }).Status -eq 200)
Assert-True "Přihlášení Designer (FR-26)" ((Invoke-Json $des "POST" "/api/auth/login" @{ email="designer@teriyakiboyz.cz"; password="designer123" }).Status -eq 200)
Assert-True "Přihlášení Majitel (FR-26)" ((Invoke-Json $own "POST" "/api/auth/login" @{ email="majitel@teriyakiboyz.cz"; password="majitel123" }).Status -eq 200)
Assert-True "Přihlášení Správce (FR-26)" ((Invoke-Json $adm "POST" "/api/auth/login" @{ email="spravce@teriyakiboyz.cz"; password="spravce123" }).Status -eq 200)

$designers = (Invoke-Json $mgr "GET" "/api/designers").Data
$designerId = $designers[0].id

# Fake PNG / SVG bytes
$svgSample = "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10' fill='red'/></svg>"
$pngSample = "PNGDATA_DUMMY_RENDER_CONTENT"
$futureDate = (Get-Date).AddDays(20).ToString("yyyy-MM-dd")

# ============================================================
# SCÉNÁŘ 1: HAPPY PATH (UC-01 -> UC-02 -> UC-03 -> UC-04 -> UC-07 -> UC-08)
# ============================================================
$hp = Invoke-Multipart $anon "/api/public/inquiries" @{
    jmeno_nazev = "Apex Racing Team"
    email = "apex@racing.cz"
    adresa = "Okruhová 1, Hradec Králové"
    ico = "12345678"
    typ_vozu = "Porsche 911 GT3 R"
    hex_barvy = "#E11D48, #0F172A"
    popis_stylu = "Moderní motorsport polep s červenými pruhy."
    pozadovany_termin = $futureDate
} @(
    @{ Field="loga"; FileName="team_logo.svg"; Content=$svgSample },
    @{ Field="reference"; FileName="ref1.jpg"; Content=$pngSample }
)
Assert-True "AC-01/FR-01: Validní poptávka přejde do K_TRIAZI s číslem ZK-RRRR-NNNN" ($hp.Status -eq 201 -and $hp.Data.stav -eq "K_TRIAZI" -and $hp.Data.cislo -match "^ZK-\d{4}-\d{4}$")
$hpId = $hp.Data.id
$hpToken = $hp.Data.token

# AC-45: RBAC - Designer nemůže provést triáž (403)
$rbacTest = Invoke-Json $des "POST" "/api/orders/$hpId/triage/accept" @{ rozsah="x"; potvrzenyTermin=$futureDate; cena=2500; designerId=$designerId }
Assert-True "AC-45/FR-26: Designer nesmí provést triáž (HTTP 403)" ($rbacTest.Status -eq 403)

# AC-09: Triáž bez ceny selže (400)
$triageBad = Invoke-Json $mgr "POST" "/api/orders/$hpId/triage/accept" @{ rozsah="Polep"; potvrzenyTermin=$futureDate; designerId=$designerId }
Assert-True "AC-09/FR-06: Přijetí bez ceny selže (HTTP 400)" ($triageBad.Status -eq 400)

# AC-10: Triáž přijata -> V_NAVRHU
$triageOk = Invoke-Json $mgr "POST" "/api/orders/$hpId/triage/accept" @{ rozsah="Kompletní polep"; potvrzenyTermin=$futureDate; kapacitaPoznamka="OK"; cena=2500; designerId=$designerId }
Assert-True "AC-10/FR-06: Přijetí v triáži převede do V_NAVRHU" ($triageOk.Status -eq 200 -and $triageOk.Data.stav -eq "V_NAVRHU")

# AC-14: Bez obrázku nelze označit náhled jako připravený
$prevEmpty = Invoke-Multipart $des "/api/orders/$hpId/preview" @{} @()
Assert-True "AC-14/FR-09: Bez nahraného obrázku nelze náhled připravit (HTTP 400)" ($prevEmpty.Status -eq 400)

# AC-15: Nahrání náhledu -> NAHLED_K_ODESLANI
$prevOk = Invoke-Multipart $des "/api/orders/$hpId/preview" @{} @(
    @{ Field="nahledy"; FileName="render_v1.png"; Content=$pngSample }
)
Assert-True "AC-15/FR-09: Nahrání náhledu převede do NAHLED_K_ODESLANI" ($prevOk.Status -eq 200 -and $prevOk.Data.stav -eq "NAHLED_K_ODESLANI")

# AC-16: Odeslání náhledu manažerem -> CEKA_NA_ZPETNOU_VAZBU
$sendPrev = Invoke-Json $mgr "POST" "/api/orders/$hpId/preview/send"
Assert-True "AC-16/FR-10: Odeslání náhledu převede do CEKA_NA_ZPETNOU_VAZBU" ($sendPrev.Status -eq 200 -and $sendPrev.Data.stav -eq "CEKA_NA_ZPETNOU_VAZBU")

# AC-19/AC-30: Schválení návrhu -> automatická faktura + CEKA_NA_PLATBU
$approve = Invoke-Json $anon "POST" "/api/public/token/$hpToken/feedback" @{ rozhodnuti="SCHVALENO"; pripominky=@() }
Assert-True "AC-19/AC-30: Schválení návrhu spustí fakturaci -> CEKA_NA_PLATBU" ($approve.Status -eq 200 -and $approve.Data.stav -eq "CEKA_NA_PLATBU")

# AC-18: Druhé odeslání zpětné vazby téhož kola odmítnuto
$dupFb = Invoke-Json $anon "POST" "/api/public/token/$hpToken/feedback" @{ rozhodnuti="SCHVALENO"; pripominky=@() }
Assert-True "AC-18/FR-11: Druhé odeslání zpětné vazby odmítnuto" ($dupFb.Status -eq 409 -and $dupFb.Data.error -eq "Zpětná vazba k tomuto kolu již byla odeslána")

# AC-39: Export před úhradou blokován (HTTP 409)
$earlyExport = Invoke-Multipart $des "/api/orders/$hpId/final-export" @{ soubory_zkontrolovany="true" } @(
    @{ Field="soubory"; FileName="final.png"; Content=$pngSample }
)
Assert-True "AC-39/FR-21: Export ve stavu CEKA_NA_PLATBU vrací HTTP 409" ($earlyExport.Status -eq 409)

# Získání faktury a test formátu částky AC-60
$hpDetail = (Invoke-Json $mgr "GET" "/api/orders/$hpId").Data
$hpVs = $hpDetail.faktury[0].cislo
Assert-True "AC-60/NFR-13: Formát částky na faktuře je '2 500,00 Kč'" ($hpDetail.faktury[0].castkaText -eq "2 500,00 Kč")

# AC-32/AC-33 & neplatný HMAC podpis
$badSig = Invoke-Json $anon "POST" "/api/simulator/webhook-test" @{ vs=$hpVs; castka=2500; invalidSignature=$true }
Assert-True "AUT-04: Neplatný HMAC podpis webhooku vrací HTTP 401" ($badSig.Status -eq 401)

$lowPay = Invoke-Json $anon "POST" "/api/simulator/webhook-test" @{ vs=$hpVs; castka=1000; invalidSignature=$false }
Assert-True "AC-33/FR-18: Nižší částka -> platba NESPAROVANA" ($lowPay.Status -eq 200 -and $lowPay.Data.stav -eq "NESPAROVANA")

$unkPay = Invoke-Json $anon "POST" "/api/simulator/webhook-test" @{ vs="99999999"; castka=2500; invalidSignature=$false }
Assert-True "AC-32/FR-18: Neznámý VS -> platba NESPAROVANA" ($unkPay.Status -eq 200 -and $unkPay.Data.stav -eq "NESPAROVANA")

# AC-31: Plná platba -> K_EXPORTU
$fullPay = Invoke-Json $anon "POST" "/api/simulator/webhook-test" @{ vs=$hpVs; castka=2500; invalidSignature=$false }
$hpAfterPay = (Invoke-Json $mgr "GET" "/api/orders/$hpId").Data
Assert-True "AC-31/FR-18: Spárovaná platba převede zakázku do K_EXPORTU" ($fullPay.Data.stav -eq "SPAROVANA" -and $hpAfterPay.stav -eq "K_EXPORTU")

# AC-40: Export bez zaškrtnutí selže (400), se zaškrtnutím -> K_ODESLANI
$expUnchecked = Invoke-Multipart $des "/api/orders/$hpId/final-export" @{ soubory_zkontrolovany="false" } @(
    @{ Field="soubory"; FileName="livery_final.png"; Content=$pngSample }
)
Assert-True "AC-40/FR-21: Export bez zaškrtnutí kontroly selže (400)" ($expUnchecked.Status -eq 400)

$expOk = Invoke-Multipart $des "/api/orders/$hpId/final-export" @{ soubory_zkontrolovany="true" } @(
    @{ Field="soubory"; FileName="livery_final_v2.png"; Content=$pngSample }
)
Assert-True "AC-40/FR-21: Export se zaškrtnutím převede do K_ODESLANI" ($expOk.Status -eq 200 -and $expOk.Data.stav -eq "K_ODESLANI")

# AC-41: Odeslání finálních souborů -> DOKONCENA + stažení
$deliv = Invoke-Json $mgr "POST" "/api/orders/$hpId/deliver"
Assert-True "AC-41/FR-22: Odeslání finálních souborů uzavře zakázku jako DOKONCENA" ($deliv.Status -eq 200 -and $deliv.Data.stav -eq "DOKONCENA")

$custTok = (Invoke-Json $anon "GET" "/api/public/token/$hpToken").Data
$dlResp = $anon.GetAsync($custTok.finalniSoubory[0].url).GetAwaiter().GetResult()
Assert-True "AC-41/FR-22: Odkaz ke stažení stáhne finální soubory (HTTP 200)" ([int]$dlResp.StatusCode -eq 200)

# AC-43: Auditní historie stavů
$hpFinalDetail = (Invoke-Json $mgr "GET" "/api/orders/$hpId").Data
Assert-True "AC-43/FR-24: Kompletní auditní historie stavů zaznamenána" ($hpFinalDetail.udalosti.Count -eq 9)

# ============================================================
# SCÉNÁŘ 2: NEVALIDNÍ FORMULÁŘ, DOPLNĚNÍ, RASTROVÉ LOGO A ODMÍTNUTÍ
# ============================================================
# AC-58: Nepovolený soubor .exe odmítnut
$exeTest = Invoke-Multipart $anon "/api/public/inquiries" @{
    jmeno_nazev="Bad File"; email="bad@test.cz"; adresa="A"; typ_vozu="GT3"; hex_barvy="#112233"; popis_stylu="x"; pozadovany_termin=$futureDate
} @(
    @{ Field="loga"; FileName="virus.exe"; Content="MZ" }
)
Assert-True "AC-58/NFR-11: Nepovolený formát .exe odmítnut (400)" ($exeTest.Status -eq 400)

# AC-03/AC-04/AC-06: Nevalidní HEX + chybějící reference -> CEKA_NA_DOPLNENI + výzva
$inv = Invoke-Multipart $anon "/api/public/inquiries" @{
    jmeno_nazev = "Neúplný Tým"
    email = "neuplny@tym.cz"
    adresa = "Ulice 5, Brno"
    typ_vozu = "BMW M4 GT3"
    hex_barvy = "#12GG00"
    popis_stylu = "Modrý styl"
    pozadovany_termin = $futureDate
} @(
    @{ Field="loga"; FileName="logo.png"; Content=$pngSample }
)
Assert-True "AC-03/AC-04: Nevalidní HEX a chybějící reference -> CEKA_NA_DOPLNENI" ($inv.Status -eq 201 -and $inv.Data.stav -eq "CEKA_NA_DOPLNENI")
$invDetail = (Invoke-Json $mgr "GET" "/api/orders/$($inv.Data.id)").Data
$errFields = $invDetail.chybyKontroly | Where-Object { $_.zavaznost -eq "CHYBA" } | ForEach-Object { $_.pole }
Assert-True "AC-03/AC-04: Seznam chyb obsahuje 'HEX barvy' i 'Vizuální reference'" (($errFields -contains "HEX barvy") -and ($errFields -contains "Vizuální reference"))
$hasVyzva = @($invDetail.zpravy | Where-Object { $_.typ -eq "VYZVA_K_DOPLNENI" }).Count -eq 1
Assert-True "AC-06/FR-03: Odeslán 1 e-mail typu VYZVA_K_DOPLNENI" $hasVyzva

# AC-07 & AC-05: Doplnění údajů -> K_TRIAZI, pocetValidaci == 2, upozornění na rastrové logo PNG
$supp = Invoke-Multipart $anon "/api/public/token/$($inv.Data.token)/supplement" @{
    jmeno_nazev = "Neúplný Tým"
    email = "neuplny@tym.cz"
    adresa = "Ulice 5, Brno"
    typ_vozu = "BMW M4 GT3"
    hex_barvy = "#12AA00"
    popis_stylu = "Modrý styl"
    pozadovany_termin = $futureDate
} @(
    @{ Field="reference"; FileName="ref.png"; Content=$pngSample }
)
$invAfter = (Invoke-Json $mgr "GET" "/api/orders/$($inv.Data.id)").Data
$hasRasterWarn = @($invAfter.chybyKontroly | Where-Object { $_.zavaznost -eq "UPOZORNENI" -and $_.popis -eq "Logo není ve vektorovém formátu" }).Count -ge 1
Assert-True "AC-07/AC-05: Doplnění přejde do K_TRIAZI (validace #2) s upozorněním na PNG logo" ($supp.Data.stav -eq "K_TRIAZI" -and $supp.Data.pocetValidaci -eq 2 -and $hasRasterWarn)

# AC-11/AC-12: Odmítnutí v triáži
$rejShort = Invoke-Json $mgr "POST" "/api/orders/$($inv.Data.id)/triage/reject" @{ zduvodneni="Krátké" }
Assert-True "AC-11/FR-07: Odmítnutí < 20 znaků odmítnuto (400)" ($rejShort.Status -eq 400)
$rejOk = Invoke-Json $mgr "POST" "/api/orders/$($inv.Data.id)/triage/reject" @{ zduvodneni="Kapacita studia je v tomto termínu plně vytížena jinými zakázkami." }
Assert-True "AC-12/FR-07: Odmítnutí >= 20 znaků -> ODMITNUTA" ($rejOk.Status -eq 200 -and $rejOk.Data.stav -eq "ODMITNUTA")

# ============================================================
# SCÉNÁŘ 3: LIMIT 2 BEZPLATNÝCH REVIZÍ + PLACENÁ REVIZE + DOPLATEK
# ============================================================
$revOrder = Invoke-Multipart $anon "/api/public/inquiries" @{
    jmeno_nazev="Revizní Tým"; email="revize@tym.cz"; adresa="Traťová 9, Praha"; typ_vozu="Audi R8 LMS"; hex_barvy="#111111"; popis_stylu="Černá mat"; pozadovany_termin=$futureDate
} @(
    @{ Field="loga"; FileName="l.svg"; Content=$svgSample },
    @{ Field="reference"; FileName="r.jpg"; Content=$pngSample }
)
$rId = $revOrder.Data.id
$rTok = $revOrder.Data.token
Invoke-Json $mgr "POST" "/api/orders/$rId/triage/accept" @{ rozsah="Polep"; potvrzenyTermin=$futureDate; cena=3000; designerId=$designerId } | Out-Null

# 1. kolo připomínek -> bezplatná revize 1
Invoke-Multipart $des "/api/orders/$rId/preview" @{} @(@{ Field="nahledy"; FileName="p1.png"; Content=$pngSample }) | Out-Null
Invoke-Json $mgr "POST" "/api/orders/$rId/preview/send" | Out-Null
$fbEmpty = Invoke-Json $anon "POST" "/api/public/token/$rTok/feedback" @{ rozhodnuti="PRIPOMINKY"; pripominky=@() }
Assert-True "AC-17/FR-11: Připomínky bez bodu nelze odeslat (400)" ($fbEmpty.Status -eq 400)
$fb1 = Invoke-Json $anon "POST" "/api/public/token/$rTok/feedback" @{ rozhodnuti="PRIPOMINKY"; pripominky=@("Posunout logo na kapotě") }
Assert-True "AC-20/FR-12: 1. kolo připomínek -> V_REVIZI (čítač 1)" ($fb1.Data.stav -eq "V_REVIZI" -and $fb1.Data.pocetBezplatnychRevizi -eq 1)

# 2. kolo připomínek -> bezplatná revize 2
Invoke-Multipart $des "/api/orders/$rId/preview" @{} @(@{ Field="nahledy"; FileName="p2.png"; Content=$pngSample }) | Out-Null
Invoke-Json $mgr "POST" "/api/orders/$rId/preview/send" | Out-Null
$fb2 = Invoke-Json $anon "POST" "/api/public/token/$rTok/feedback" @{ rozhodnuti="PRIPOMINKY"; pripominky=@("Tmavší odstín pruhů") }
Assert-True "AC-20/FR-12: 2. kolo připomínek -> V_REVIZI (čítač 2)" ($fb2.Data.stav -eq "V_REVIZI" -and $fb2.Data.pocetBezplatnychRevizi -eq 2)

# 3. kolo připomínek -> K_NABIDCE_PLACENE_REVIZE (čítač zůstává 2)
Invoke-Multipart $des "/api/orders/$rId/preview" @{} @(@{ Field="nahledy"; FileName="p3.png"; Content=$pngSample }) | Out-Null
Invoke-Json $mgr "POST" "/api/orders/$rId/preview/send" | Out-Null
$fb3 = Invoke-Json $anon "POST" "/api/public/token/$rTok/feedback" @{ rozhodnuti="PRIPOMINKY"; pripominky=@("Ještě upravit zadní křídlo") }
Assert-True "AC-21/FR-12: 3. kolo připomínek -> K_NABIDCE_PLACENE_REVIZE (čítač 2)" ($fb3.Data.stav -eq "K_NABIDCE_PLACENE_REVIZE" -and $fb3.Data.pocetBezplatnychRevizi -eq 2)

# AC-23/24/25/27/28: Nabídka placené revize -> souhlas -> doplatková faktura -> úhrada -> V_REVIZI
$badOffer = Invoke-Json $mgr "POST" "/api/orders/$rId/paid-revision/offer" @{ cena=0 }
Assert-True "AC-23/FR-14: Nabídka placené revize s cenou 0 odmítnuta (400)" ($badOffer.Status -eq 400)
$okOffer = Invoke-Json $mgr "POST" "/api/orders/$rId/paid-revision/offer" @{ cena=600 }
Assert-True "AC-24/FR-14: Odeslání nabídky -> CEKA_NA_ROZHODNUTI_O_REVIZI" ($okOffer.Data.stav -eq "CEKA_NA_ROZHODNUTI_O_REVIZI")
$acceptRev = Invoke-Json $anon "POST" "/api/public/token/$rTok/revision-decision" @{ rozhodnuti="SOUHLAS" }
Assert-True "AC-25/FR-15: Souhlas s placenou revizí -> CEKA_NA_DOPLATEK" ($acceptRev.Data.stav -eq "CEKA_NA_DOPLATEK")
$rDet = (Invoke-Json $mgr "GET" "/api/orders/$rId").Data
$revInv = $rDet.faktury[0]
Assert-True "AC-27/FR-16: Doplatková faktura má typ DOPLATKOVA a částku 600 Kč" ($revInv.typ -eq "DOPLATKOVA" -and $revInv.castka -eq 600)
Invoke-Json $anon "POST" "/api/simulator/webhook-test" @{ vs=$revInv.cislo; castka=600; invalidSignature=$false } | Out-Null
$rDetPaid = (Invoke-Json $mgr "GET" "/api/orders/$rId").Data
Assert-True "AC-28/FR-16: Spárovaný doplatek -> V_REVIZI (placená revize)" ($rDetPaid.stav -eq "V_REVIZI")

# ============================================================
# SCÉNÁŘ 4: UPOMÍNKA (P7D) A ZRUŠENÍ PO DODATEČNÉ LHŮTĚ (P3D)
# ============================================================
# Schválíme předchozí zakázku po nahrání p4 -> CEKA_NA_PLATBU
Invoke-Multipart $des "/api/orders/$rId/preview" @{} @(@{ Field="nahledy"; FileName="p4.png"; Content=$pngSample }) | Out-Null
Invoke-Json $mgr "POST" "/api/orders/$rId/preview/send" | Out-Null
Invoke-Json $anon "POST" "/api/public/token/$rTok/feedback" @{ rozhodnuti="SCHVALENO"; pripominky=@() } | Out-Null

# Posun o +7 dní + 1 hodinu -> AUT-05 (PO_UPOMINCE)
$adv1 = Invoke-Json $anon "POST" "/api/simulator/clock/advance" @{ days=7; hours=1 }
$afterRem = (Invoke-Json $mgr "GET" "/api/orders/$rId").Data
Assert-True "AC-34/AC-51: Po 7 dnech + 1 h odeslána upomínka -> PO_UPOMINCE" ($afterRem.stav -eq "PO_UPOMINCE")

# Posun o další +3 dny + 1 hodinu -> AUT-06 (ZRUSENA, NEUHRAZENO_PO_UPOMINCE)
$adv2 = Invoke-Json $anon "POST" "/api/simulator/clock/advance" @{ days=3; hours=1 }
$afterCancel = (Invoke-Json $mgr "GET" "/api/orders/$rId").Data
Assert-True "AC-36/AC-37: Po dalších 3 dnech bez platby -> ZRUSENA (NEUHRAZENO_PO_UPOMINCE)" ($afterCancel.stav -eq "ZRUSENA" -and $afterCancel.duvodUkonceni -eq "NEUHRAZENO_PO_UPOMINCE")

# AC-38: Zrušenou zakázku nelze vrátit do jiného stavu
$tryReopen = Invoke-Json $mgr "POST" "/api/orders/$rId/deliver"
Assert-True "AC-38/FR-20: Zrušenou zakázku nelze posunout dál (409)" ($tryReopen.Status -eq 409)

Invoke-Json $anon "POST" "/api/simulator/clock/reset" | Out-Null

# ============================================================
# SCÉNÁŘ 5: NFR-07 (404 token), NFR-08 (GDPR), NFR-09 (výpadek e-mailu), FR-25 (metriky), FR-27 (nastavení)
# ============================================================
$badTok = Invoke-Json $anon "GET" "/api/public/token/neplatny-token-xyz-123"
Assert-True "AC-53/NFR-07: Neplatný token vrací HTTP 404" ($badTok.Status -eq 404)

# AC-55: GDPR anonymizace (Majitel)
$anonRes = Invoke-Json $own "POST" "/api/customers/$($hpFinalDetail.zakaznik.id)/anonymize"
$hpAfterAnon = (Invoke-Json $own "GET" "/api/orders/$hpId").Data
Assert-True "AC-55/NFR-08: Anonymizace odstraní jméno/e-mail zákazníka, ale zachová fakturu" (
    $anonRes.Status -eq 200 -and
    $hpAfterAnon.zakaznik.anonymizovano -eq $true -and
    $hpAfterAnon.zakaznik.jmenoNazev -eq "ANONYMIZOVÁNO" -and
    $hpAfterAnon.faktury[0].odberatelJmeno -eq "Apex Racing Team"
)

# AC-56: Simulace výpadku e-mailové služby (NFR-09: 4 pokusy -> CHYBA, stav zakázky zachován)
Invoke-Json $anon "POST" "/api/simulator/outage" @{ emailOutage=$true } | Out-Null
$outOrder = Invoke-Multipart $anon "/api/public/inquiries" @{
    jmeno_nazev="Outage Test"; email="out@test.cz"; adresa="A"; typ_vozu="GT3"; hex_barvy="#FFFFFF"; popis_stylu="Test"; pozadovany_termin=$futureDate
} @(
    @{ Field="loga"; FileName="l.svg"; Content=$svgSample },
    @{ Field="reference"; FileName="r.jpg"; Content=$pngSample }
)
$outDet = (Invoke-Json $mgr "GET" "/api/orders/$($outOrder.Data.id)").Data
Assert-True "AC-56/NFR-09: Při výpadku IF-01 má zpráva 4 pokusy a stav CHYBA, stav zakázky (K_TRIAZI) zachován" (
    $outDet.stav -eq "K_TRIAZI" -and
    $outDet.zpravy[0].stav -eq "CHYBA" -and
    $outDet.zpravy[0].pokusy -eq 4
)
Invoke-Json $anon "POST" "/api/simulator/outage" @{ emailOutage=$false } | Out-Null

# AC-46/AC-61: Dynamická změna nastavení (FR-27 / NFR-14)
$setRes = Invoke-Json $adm "PUT" "/api/settings" @{ SPLATNOST_DNI="10"; LIMIT_REVIZI="3" }
Assert-True "AC-46/AC-61/FR-27: Správce změní splatnost na 10 dní a limit revizí na 3" ($setRes.Status -eq 200)

# AC-44: Report metrik TO-BE
$metrics = (Invoke-Json $own "GET" "/api/metrics").Data
Assert-True "AC-44/FR-25: Report metrik vrací 4 metriky (3 validní napoprvé ze 4 = 75 %)" (
    $metrics.celkemZakazek -eq 4 -and
    $metrics.dokoncenychZakazek -eq 1 -and
    $metrics.poptavkyKompletniNapoprvePct -eq 75
)

# AC-54: Kontrola, že db.json neobsahuje hesla v čitelné podobě
$dbContent = Get-Content "src/TeriyakiBoyz.App/App_Data/db.json" -Raw
Assert-True "AC-54/NFR-07: Databáze neobsahuje hesla v čitelné podobě" (
    ($dbContent -notmatch "manazer123") -and ($dbContent -notmatch "designer123") -and ($dbContent -match 'PBKDF2\$SHA256')
)

Write-Host ""
Write-Host "========================================="
Write-Host "VÝSLEDEK TESTŮ: $passed PASSED, $failed FAILED"
Write-Host "========================================="
if ($failed -gt 0) { exit 1 }
