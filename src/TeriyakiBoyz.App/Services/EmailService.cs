using TeriyakiBoyz.App.Models;

namespace TeriyakiBoyz.App.Services;

/// <summary>
/// IF-01: Simulátor e-mailové služby s podporou simulace výpadku a 3x opakování (NFR-09 / AC-56).
/// </summary>
public sealed class EmailService
{
    private readonly ClockService _clock;
    private readonly object _lock = new();
    private bool _simulateOutage;

    public EmailService(ClockService clock)
    {
        _clock = clock;
    }

    public bool SimulateOutage
    {
        get { lock (_lock) return _simulateOutage; }
        set { lock (_lock) _simulateOutage = value; }
    }

    /// <summary>
    /// Vytvoří záznam Zprava a pokusí se jej odeslat. Při výpadku simuluje 3 opakování (celkem 4 pokusy)
    /// a označí zprávu jako CHYBA (NFR-09 / AC-56), aniž by se ztratil stavový přechod zakázky.
    /// </summary>
    public Zprava Send(
        DatabaseState db,
        Guid zakazkaId,
        ZpravaTyp typ,
        string prijemce,
        string predmet,
        string telo,
        string? odkaz = null)
    {
        var now = _clock.UtcNow;
        var msg = new Zprava
        {
            Id = Guid.NewGuid(),
            ZakazkaId = zakazkaId,
            Typ = typ,
            Prijemce = prijemce,
            Predmet = predmet,
            Telo = telo,
            Odkaz = odkaz,
            Vytvoreno = now,
            Pokusy = 0,
            Stav = ZpravaStav.CEKA
        };

        TryDeliver(msg);
        db.Zpravy.Add(msg);
        return msg;
    }

    public void TryDeliver(Zprava msg)
    {
        if (string.IsNullOrWhiteSpace(msg.Prijemce) || !msg.Prijemce.Contains('@'))
        {
            msg.Pokusy = 4;
            msg.Stav = ZpravaStav.CHYBA;
            msg.PosledniChyba = "Neplatná e-mailová adresa příjemce.";
            return;
        }

        if (SimulateOutage)
        {
            // NFR-09: 1. pokus + 3 automatická opakování (po 1, 5 a 15 min) = 4 pokusy -> stav CHYBA
            msg.Pokusy = 4;
            msg.Stav = ZpravaStav.CHYBA;
            msg.PosledniChyba = "Simulovaný výpadek e-mailové služby IF-01 (vyčerpány 3 opakované pokusy: +1 min, +5 min, +15 min).";
            return;
        }

        msg.Pokusy = Math.Max(1, msg.Pokusy + 1);
        msg.Stav = ZpravaStav.ODESLANO;
        msg.Odeslano = _clock.UtcNow;
        msg.PosledniChyba = null;
    }
}
