using System.Text.Json.Serialization;

namespace TeriyakiBoyz.App.Models;

// ============================================================
// Výčtové typy přesně dle OMO1 Ú5 (kap. 7.1 a 7.3)
// ============================================================

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum ZakazkaStav
{
    NOVA,
    CEKA_NA_DOPLNENI,
    K_TRIAZI,
    ODMITNUTA,
    V_NAVRHU,
    NAHLED_K_ODESLANI,
    CEKA_NA_ZPETNOU_VAZBU,
    V_REVIZI,
    K_NABIDCE_PLACENE_REVIZE,
    CEKA_NA_ROZHODNUTI_O_REVIZI,
    CEKA_NA_DOPLATEK,
    CEKA_NA_PLATBU,
    PO_UPOMINCE,
    K_EXPORTU,
    K_ODESLANI,
    DOKONCENA,
    ZRUSENA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum DuvodUkonceni
{
    ODMITNUTI,
    NESOUHLAS_S_PLACENOU_REVIZI,
    NEUHRAZEN_DOPLATEK,
    NEUHRAZENO_PO_UPOMINCE
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum PrilohaTyp
{
    LOGO,
    REFERENCE,
    NAHLED,
    FINALNI_SOUBOR
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum ChybaZavaznost
{
    CHYBA,
    UPOZORNENI
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum KoloRozhodnuti
{
    SCHVALENO,
    PRIPOMINKY
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum TypRevize
{
    BEZPLATNA,
    PLACENA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum NabidkaRozhodnuti
{
    SOUHLAS,
    NESOUHLAS
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum FakturaTyp
{
    ZAKLADNI,
    DOPLATKOVA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum FakturaStav
{
    VYSTAVENA,
    PO_SPLATNOSTI,
    UHRAZENA,
    ZRUSENA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum PlatbaStav
{
    SPAROVANA,
    NESPAROVANA,
    RUCNE_POTVRZENA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum PlatbaZdroj
{
    BRANA,
    BANKA,
    RUCNE
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum ZpravaTyp
{
    POTVRZENI_PRIJETI,
    VYZVA_K_DOPLNENI,
    ODMITNUTI,
    NAHLED,
    NABIDKA_REVIZE,
    FAKTURA,
    DOPLATKOVA_FAKTURA,
    UPOMINKA,
    OZNAMENI_O_ZRUSENI,
    FINALNI_SOUBORY
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum ZpravaStav
{
    CEKA,
    ODESLANO,
    CHYBA
}

[JsonConverter(typeof(JsonStringEnumConverter))]
public enum UzivatelRole
{
    MANAZER,
    DESIGNER,
    MAJITEL,
    SPRAVCE
}

// ============================================================
// 12 entit datového modelu dle OMO1 Ú5 kap. 7.1
// ============================================================

public sealed class Zakaznik
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string JmenoNazev { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string Adresa { get; set; } = string.Empty;
    public string? Ico { get; set; }
    public DateTime Vytvoreno { get; set; }
    public bool Anonymizovano { get; set; }
}

public sealed class Zakazka
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Cislo { get; set; } = string.Empty; // ZK-RRRR-NNNN
    public Guid ZakaznikId { get; set; }
    public ZakazkaStav Stav { get; set; } = ZakazkaStav.NOVA;
    public string TypVozu { get; set; } = string.Empty;
    public List<string> HexBarvy { get; set; } = new();
    public string PopisStylu { get; set; } = string.Empty;
    public DateOnly? PozadovanyTermin { get; set; }
    public string? Rozsah { get; set; }
    public DateOnly? PotvrzenyTermin { get; set; }
    public string? KapacitaPoznamka { get; set; }
    public decimal? Cena { get; set; }
    public Guid? DesignerId { get; set; }
    public int PocetBezplatnychRevizi { get; set; }
    public int PocetValidaci { get; set; }
    public DuvodUkonceni? DuvodUkonceni { get; set; }
    public string? ZduvodneniOdmitnuti { get; set; }
    public string Token { get; set; } = string.Empty; // 43+ znaků, >= 128 bit entropie
    public DateTime Prijato { get; set; }
    public DateTime? Ukonceno { get; set; }
    // Pomocné interní pole (UC-03 A1 / UC-05 A1 / UC-08 A1)
    public string? InterniPoznamka { get; set; }
    public bool SouboryZkontrolovany { get; set; }
    public bool ZpracovanaRevize { get; set; }
}

public sealed class Priloha
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public Guid? KoloId { get; set; }
    public PrilohaTyp Typ { get; set; }
    public string NazevSouboru { get; set; } = string.Empty;
    public string Format { get; set; } = string.Empty;
    public long VelikostB { get; set; }
    public bool JeVektor { get; set; }
    public string Cesta { get; set; } = string.Empty;
    public string Nahral { get; set; } = string.Empty; // ZAKAZNIK nebo ID uživatele
    public DateTime Nahrano { get; set; }
}

public sealed class ChybaKontroly
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public int Pruchod { get; set; }
    public string Pole { get; set; } = string.Empty;
    public ChybaZavaznost Zavaznost { get; set; }
    public string Popis { get; set; } = string.Empty;
}

public sealed class KoloSchvalovani
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public int Poradi { get; set; }
    public DateTime Odeslano { get; set; }
    public KoloRozhodnuti? Rozhodnuti { get; set; }
    public List<string> Pripominky { get; set; } = new();
    public DateTime? OdpovedPrijata { get; set; }
    public TypRevize? TypRevize { get; set; }
}

public sealed class NabidkaPlaceneRevize
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public Guid KoloId { get; set; }
    public decimal Cena { get; set; }
    public DateTime Odeslano { get; set; }
    public NabidkaRozhodnuti? Rozhodnuti { get; set; }
    public DateTime? Rozhodnuto { get; set; }
}

public sealed class Faktura
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public Guid? NabidkaId { get; set; }
    public string Cislo { get; set; } = string.Empty; // Unikátní, slouží jako VS
    public FakturaTyp Typ { get; set; }
    public decimal Castka { get; set; }
    public DateOnly Vystaveno { get; set; }
    public DateOnly Splatnost { get; set; }
    public DateTime VystavenoUtc { get; set; }
    public DateTime SplatnostUtc { get; set; }
    public string? PlatebniOdkaz { get; set; }
    public FakturaStav Stav { get; set; } = FakturaStav.VYSTAVENA;
    public DateTime? UpominkaOdeslana { get; set; }
    public DateTime? Uhrazeno { get; set; }
    // Snapshot fakturačních údajů zachovaný i po GDPR anonymizaci zákazníka (NFR-08 / AC-55)
    public string OdberatelJmeno { get; set; } = string.Empty;
    public string OdberatelAdresa { get; set; } = string.Empty;
    public string? OdberatelIco { get; set; }
    public string OdberatelEmail { get; set; } = string.Empty;
    // Snapshot dodatečné lhůty v době vystavení (FR-27 / AC-46)
    public int LhutaPoUpominceDni { get; set; } = 3;
}

public sealed class Platba
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid? FakturaId { get; set; }
    public string ExterniId { get; set; } = string.Empty;
    public string? Vs { get; set; }
    public decimal Castka { get; set; }
    public string Mena { get; set; } = "CZK";
    public DateTime Prijato { get; set; }
    public PlatbaStav Stav { get; set; }
    public PlatbaZdroj Zdroj { get; set; }
    public string? Poznamka { get; set; }
}

public sealed class Zprava
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public ZpravaTyp Typ { get; set; }
    public string Prijemce { get; set; } = string.Empty;
    public string Predmet { get; set; } = string.Empty;
    public string Telo { get; set; } = string.Empty;
    public string? Odkaz { get; set; }
    public DateTime Vytvoreno { get; set; }
    public DateTime? Odeslano { get; set; }
    public int Pokusy { get; set; }
    public ZpravaStav Stav { get; set; } = ZpravaStav.CEKA;
    public string? PosledniChyba { get; set; }
}

public sealed class Uzivatel
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public string Jmeno { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string HesloHash { get; set; } = string.Empty;
    public UzivatelRole Role { get; set; }
    public bool Aktivni { get; set; } = true;
}

public sealed class Udalost
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid ZakazkaId { get; set; }
    public ZakazkaStav? ZeStavu { get; set; }
    public ZakazkaStav DoStavu { get; set; }
    public DateTime Cas { get; set; }
    public string Puvodce { get; set; } = string.Empty; // ID uživatele, ZAKAZNIK nebo SYSTEM
    public string? Poznamka { get; set; }
}

public sealed class Nastaveni
{
    public string Klic { get; set; } = string.Empty;
    public string Hodnota { get; set; } = string.Empty;
    public Guid Zmenil { get; set; }
    public DateTime Zmeneno { get; set; }
}

public sealed class DatabaseState
{
    public int PosledniCisloZakazky { get; set; }
    public int PosledniCisloFaktury { get; set; }
    public List<Zakaznik> Zakaznici { get; set; } = new();
    public List<Zakazka> Zakazky { get; set; } = new();
    public List<Priloha> Prilohy { get; set; } = new();
    public List<ChybaKontroly> ChybyKontroly { get; set; } = new();
    public List<KoloSchvalovani> KolaSchvalovani { get; set; } = new();
    public List<NabidkaPlaceneRevize> NabidkyRevizi { get; set; } = new();
    public List<Faktura> Faktury { get; set; } = new();
    public List<Platba> Platby { get; set; } = new();
    public List<Zprava> Zpravy { get; set; } = new();
    public List<Uzivatel> Uzivatele { get; set; } = new();
    public List<Udalost> Udalosti { get; set; } = new();
    public List<Nastaveni> Nastaveni { get; set; } = new();
}
