using TeriyakiBoyz.App.Models;

namespace TeriyakiBoyz.App.Services;

/// <summary>
/// IF-03: Interní úložiště souborů s validací NFR-11 (formáty a velikostní limity).
/// </summary>
public sealed class FileStorageService
{
    public const long MaxFileSizeBytes = 25L * 1024 * 1024;   // 25 MB na soubor (NFR-11)
    public const long MaxOrderSizeBytes = 100L * 1024 * 1024; // 100 MB na poptávku (NFR-11)

    public static readonly HashSet<string> AllowedFormats = new(StringComparer.OrdinalIgnoreCase)
    {
        "SVG", "AI", "EPS", "PDF", "PNG", "JPG", "JPEG"
    };

    public static readonly HashSet<string> PreviewFormats = new(StringComparer.OrdinalIgnoreCase)
    {
        "PNG", "JPG", "JPEG"
    };

    public static readonly HashSet<string> VectorFormats = new(StringComparer.OrdinalIgnoreCase)
    {
        "SVG", "AI", "EPS", "PDF"
    };

    private readonly string _uploadsRoot;

    public FileStorageService(IWebHostEnvironment env)
    {
        _uploadsRoot = Path.Combine(env.ContentRootPath, "uploads");
        Directory.CreateDirectory(_uploadsRoot);
    }

    public static string NormalizeFormat(string fileName)
    {
        var ext = Path.GetExtension(fileName).TrimStart('.').ToUpperInvariant();
        return ext == "JPEG" ? "JPG" : ext;
    }

    public static (bool Ok, string? Error) ValidateFile(IFormFile file, bool previewOnly = false)
    {
        var format = NormalizeFormat(file.FileName);
        if (previewOnly)
        {
            if (!PreviewFormats.Contains(format))
                return (false, $"Soubor „{file.FileName}“ musí být obrázek ve formátu PNG nebo JPG.");
        }
        else
        {
            if (!AllowedFormats.Contains(format))
                return (false, $"Soubor „{file.FileName}“ má nepovolený formát (.{format}). Povolené formáty: SVG, AI, EPS, PDF, PNG, JPG.");
        }

        if (file.Length <= 0)
            return (false, $"Soubor „{file.FileName}“ je prázdný.");

        if (file.Length > MaxFileSizeBytes)
            return (false, $"Soubor „{file.FileName}“ překračuje limit 25 MB.");

        return (true, null);
    }

    public async Task<Priloha> SaveFileAsync(
        IFormFile file,
        Guid zakazkaId,
        PrilohaTyp typ,
        string nahral,
        DateTime now,
        Guid? koloId = null)
    {
        var format = NormalizeFormat(file.FileName);
        var safeOrderDir = Path.Combine(_uploadsRoot, zakazkaId.ToString("N"));
        Directory.CreateDirectory(safeOrderDir);

        var fileId = Guid.NewGuid();
        var safeFileName = Path.GetFileName(file.FileName);
        var diskName = $"{fileId:N}_{safeFileName}";
        var fullPath = Path.Combine(safeOrderDir, diskName);

        await using (var fs = File.Create(fullPath))
        {
            await file.CopyToAsync(fs);
        }

        return new Priloha
        {
            Id = fileId,
            ZakazkaId = zakazkaId,
            KoloId = koloId,
            Typ = typ,
            NazevSouboru = safeFileName,
            Format = format,
            VelikostB = file.Length,
            JeVektor = VectorFormats.Contains(format),
            Cesta = Path.Combine(zakazkaId.ToString("N"), diskName),
            Nahral = nahral,
            Nahrano = now
        };
    }

    public string GetAbsolutePath(string relativePath)
    {
        return Path.Combine(_uploadsRoot, relativePath);
    }

    public static string GetContentType(string format) => format.ToUpperInvariant() switch
    {
        "SVG" => "image/svg+xml",
        "PNG" => "image/png",
        "JPG" or "JPEG" => "image/jpeg",
        "PDF" => "application/pdf",
        "AI" or "EPS" => "application/postscript",
        _ => "application/octet-stream"
    };
}
