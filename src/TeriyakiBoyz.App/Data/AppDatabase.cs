using System.Text.Json;
using TeriyakiBoyz.App.Models;
using TeriyakiBoyz.App.Services;

namespace TeriyakiBoyz.App.Data;

/// <summary>
/// Vláknově bezpečné lokální JSON úložiště pro všech 12 entit modelu Ú5.
/// </summary>
public sealed class AppDatabase
{
    private readonly object _lock = new();
    private readonly string _dbPath;
    private readonly SecurityService _security;
    private readonly ClockService _clock;
    private readonly JsonSerializerOptions _jsonOptions = new()
    {
        WriteIndented = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private DatabaseState _state = new();

    public AppDatabase(IWebHostEnvironment env, SecurityService security, ClockService clock)
    {
        _security = security;
        _clock = clock;
        var dataDir = Path.Combine(env.ContentRootPath, "App_Data");
        Directory.CreateDirectory(dataDir);
        _dbPath = Path.Combine(dataDir, "db.json");
        LoadOrSeed();
    }

    public T Read<T>(Func<DatabaseState, T> action)
    {
        lock (_lock)
        {
            return action(_state);
        }
    }

    public T Write<T>(Func<DatabaseState, T> action)
    {
        lock (_lock)
        {
            var result = action(_state);
            SaveLocked();
            return result;
        }
    }

    public void Write(Action<DatabaseState> action)
    {
        lock (_lock)
        {
            action(_state);
            SaveLocked();
        }
    }

    public void ResetToSeed()
    {
        lock (_lock)
        {
            _state = CreateSeedState();
            SaveLocked();
        }
    }

    private void LoadOrSeed()
    {
        lock (_lock)
        {
            if (File.Exists(_dbPath))
            {
                try
                {
                    var json = File.ReadAllText(_dbPath);
                    var loaded = JsonSerializer.Deserialize<DatabaseState>(json, _jsonOptions);
                    if (loaded != null && loaded.Uzivatele.Count > 0)
                    {
                        _state = loaded;
                        EnsureDefaultSettings(_state);
                        return;
                    }
                }
                catch
                {
                    // Poškozený soubor nahradíme čistým seedem
                }
            }

            _state = CreateSeedState();
            SaveLocked();
        }
    }

    private DatabaseState CreateSeedState()
    {
        var now = _clock.UtcNow;
        var spravceId = Guid.Parse("10000000-0000-0000-0000-000000000004");
        var state = new DatabaseState
        {
            PosledniCisloZakazky = 0,
            PosledniCisloFaktury = 0,
            Uzivatele = new List<Uzivatel>
            {
                new()
                {
                    Id = Guid.Parse("10000000-0000-0000-0000-000000000001"),
                    Jmeno = "Marek Bulíček (Manažer)",
                    Email = "manazer@teriyakiboyz.cz",
                    HesloHash = _security.HashPassword("manazer123"),
                    Role = UzivatelRole.MANAZER,
                    Aktivni = true
                },
                new()
                {
                    Id = Guid.Parse("10000000-0000-0000-0000-000000000002"),
                    Jmeno = "Jakub Plecháč (Designer)",
                    Email = "designer@teriyakiboyz.cz",
                    HesloHash = _security.HashPassword("designer123"),
                    Role = UzivatelRole.DESIGNER,
                    Aktivni = true
                },
                new()
                {
                    Id = Guid.Parse("10000000-0000-0000-0000-000000000005"),
                    Jmeno = "Petra Nováková (Designer)",
                    Email = "designer2@teriyakiboyz.cz",
                    HesloHash = _security.HashPassword("designer123"),
                    Role = UzivatelRole.DESIGNER,
                    Aktivni = true
                },
                new()
                {
                    Id = Guid.Parse("10000000-0000-0000-0000-000000000003"),
                    Jmeno = "Tomáš Dvořák (Majitel)",
                    Email = "majitel@teriyakiboyz.cz",
                    HesloHash = _security.HashPassword("majitel123"),
                    Role = UzivatelRole.MAJITEL,
                    Aktivni = true
                },
                new()
                {
                    Id = spravceId,
                    Jmeno = "Admin Systému (Správce)",
                    Email = "spravce@teriyakiboyz.cz",
                    HesloHash = _security.HashPassword("spravce123"),
                    Role = UzivatelRole.SPRAVCE,
                    Aktivni = true
                }
            }
        };

        EnsureDefaultSettings(state, spravceId, now);
        return state;
    }

    private void EnsureDefaultSettings(DatabaseState state, Guid? defaultUserId = null, DateTime? nowOverride = null)
    {
        var userId = defaultUserId ?? state.Uzivatele.FirstOrDefault(u => u.Role == UzivatelRole.SPRAVCE)?.Id ?? Guid.Empty;
        var now = nowOverride ?? _clock.UtcNow;

        var defaults = new Dictionary<string, string>
        {
            ["LIMIT_REVIZI"] = "2",
            ["SPLATNOST_DNI"] = "7",
            ["LHUTA_PO_UPOMINCE_DNI"] = "3",
            ["LHUTA_DOPLATEK_DNI"] = "7",
            ["SABLONA_VYZVA_DOPLNENI"] = "Dobrý den, v poptávce {CISLO} chybí nebo jsou chybně vyplněny následující údaje:\n{CHYBY}\nDoplňte je prosím přes odkaz: {ODKAZ}",
            ["SABLONA_FAKTURA"] = "Dobrý den, Váš návrh pro zakázku {CISLO} byl schválen. Vystavili jsme fakturu č. {VS} na částku {CASTKA} se splatností do {SPLATNOST}. Platební odkaz: {ODKAZ}",
            ["SABLONA_UPOMINKA"] = "Dobrý den, faktura č. {VS} k zakázce {CISLO} na částku {CASTKA} je po splatnosti. Uhradit ji můžete v dodatečné lhůtě {LHUTA} dnů přes odkaz: {ODKAZ}",
            ["SABLONA_ZRUSENI"] = "Dobrý den, zakázka {CISLO} byla zrušena z důvodu: {DUVOD}."
        };

        foreach (var kv in defaults)
        {
            if (!state.Nastaveni.Any(n => n.Klic == kv.Key))
            {
                state.Nastaveni.Add(new Nastaveni
                {
                    Klic = kv.Key,
                    Hodnota = kv.Value,
                    Zmenil = userId,
                    Zmeneno = now
                });
            }
        }
    }

    private void SaveLocked()
    {
        var tempPath = _dbPath + ".tmp";
        var json = JsonSerializer.Serialize(_state, _jsonOptions);
        File.WriteAllText(tempPath, json);
        File.Move(tempPath, _dbPath, overwrite: true);
    }
}
