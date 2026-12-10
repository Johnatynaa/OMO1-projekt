using System.Security.Cryptography;
using System.Text;

namespace TeriyakiBoyz.App.Services;

public sealed class SecurityService
{
    private const int SaltSize = 16; // 128 bit
    private const int KeySize = 32;  // 256 bit
    private const int Iterations = 100_000;

    // Deterministické klíče pro prototyp (v produkci z proměnných prostředí / KeyVault)
    private readonly byte[] _sessionSecret;
    private readonly byte[] _webhookSecret;

    public SecurityService(IConfiguration config)
    {
        var sessionKey = config["Security:SessionSecret"] ?? "TeriyakiBoyz-OMO1-U6-SessionSecret-2026-DevOnly!";
        var webhookKey = config["Security:WebhookSecret"] ?? "TeriyakiBoyz-IF02-WebhookHmacSecret-2026";
        _sessionSecret = Encoding.UTF8.GetBytes(sessionKey);
        _webhookSecret = Encoding.UTF8.GetBytes(webhookKey);
    }

    public string HashPassword(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltSize);
        var hash = Rfc2898DeriveBytes.Pbkdf2(password, salt, Iterations, HashAlgorithmName.SHA256, KeySize);
        return $"PBKDF2$SHA256${Iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public bool VerifyPassword(string password, string storedHash)
    {
        var parts = storedHash.Split('$');
        if (parts.Length != 5 || parts[0] != "PBKDF2")
            return false;

        if (!int.TryParse(parts[2], out var iterations))
            return false;

        var salt = Convert.FromBase64String(parts[3]);
        var expectedHash = Convert.FromBase64String(parts[4]);
        var actualHash = Rfc2898DeriveBytes.Pbkdf2(password, salt, iterations, HashAlgorithmName.SHA256, expectedHash.Length);
        return CryptographicOperations.FixedTimeEquals(actualHash, expectedHash);
    }

    /// <summary>
    /// Generuje náhodný URL-safe token o délce 43 znaků (256 bitů entropie > 128 bitů dle NFR-07).
    /// </summary>
    public string GenerateCustomerToken()
    {
        var bytes = RandomNumberGenerator.GetBytes(32); // 256 bitů -> 43 base64url znaků
        return Convert.ToBase64String(bytes)
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');
    }

    public string CreateSessionToken(Guid userId, DateTime expiresUtc)
    {
        var payload = $"{userId:N}|{expiresUtc.Ticks}";
        var sig = ComputeHmacHex(_sessionSecret, payload);
        var combined = $"{payload}|{sig}";
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(combined));
    }

    public Guid? ValidateSessionToken(string? token)
    {
        if (string.IsNullOrWhiteSpace(token))
            return null;

        try
        {
            var decoded = Encoding.UTF8.GetString(Convert.FromBase64String(token));
            var parts = decoded.Split('|');
            if (parts.Length != 3)
                return null;

            var payload = $"{parts[0]}|{parts[1]}";
            var expectedSig = ComputeHmacHex(_sessionSecret, payload);
            if (!CryptographicOperations.FixedTimeEquals(
                    Encoding.UTF8.GetBytes(expectedSig),
                    Encoding.UTF8.GetBytes(parts[2])))
                return null;

            if (!long.TryParse(parts[1], out var ticks))
                return null;

            if (DateTime.UtcNow.Ticks > ticks)
                return null;

            return Guid.TryParseExact(parts[0], "N", out var userId) ? userId : null;
        }
        catch
        {
            return null;
        }
    }

    public string ComputeWebhookSignature(string payload) => ComputeHmacHex(_webhookSecret, payload);

    public bool VerifyWebhookSignature(string payload, string? signature)
    {
        if (string.IsNullOrWhiteSpace(signature))
            return false;

        var expected = ComputeWebhookSignature(payload);
        return CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(expected.ToLowerInvariant()),
            Encoding.UTF8.GetBytes(signature.Trim().ToLowerInvariant()));
    }

    private static string ComputeHmacHex(byte[] secret, string data)
    {
        using var hmac = new HMACSHA256(secret);
        var hash = hmac.ComputeHash(Encoding.UTF8.GetBytes(data));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }
}
