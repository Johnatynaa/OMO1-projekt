namespace TeriyakiBoyz.App.Services;

/// <summary>
/// IF-02: Simulátor platební brány / bankovních notifikací (generování platebního odkazu + HMAC podpis).
/// </summary>
public sealed class PaymentGatewayService
{
    private readonly SecurityService _security;
    private readonly object _lock = new();
    private bool _simulateOutage;

    public PaymentGatewayService(SecurityService security)
    {
        _security = security;
    }

    public bool SimulateOutage
    {
        get { lock (_lock) return _simulateOutage; }
        set { lock (_lock) _simulateOutage = value; }
    }

    public (bool Ok, string? PaymentUrl, string? Error) CreatePaymentLink(string vs, decimal castka, string popis)
    {
        if (SimulateOutage)
        {
            return (false, null, "Simulovaný výpadek platební brány IF-02 (vyčerpány 3 opakované pokusy). Faktura odeslána s bankovním spojením.");
        }

        return (true, $"/platba/{vs}", null);
    }

    public string SignWebhookPayload(string rawJson) => _security.ComputeWebhookSignature(rawJson);

    public bool VerifyWebhook(string rawJson, string? signature) => _security.VerifyWebhookSignature(rawJson, signature);
}
