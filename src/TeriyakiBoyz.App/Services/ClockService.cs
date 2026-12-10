namespace TeriyakiBoyz.App.Services;

/// <summary>
/// Virtuální hodiny umožňující deterministické testování časovačů P7D / P3D (AC-51).
/// </summary>
public sealed class ClockService
{
    private readonly object _lock = new();
    private TimeSpan _offset = TimeSpan.Zero;

    public DateTime UtcNow
    {
        get
        {
            lock (_lock)
            {
                return DateTime.UtcNow.Add(_offset);
            }
        }
    }

    public DateOnly Today => DateOnly.FromDateTime(UtcNow);

    public TimeSpan Offset
    {
        get
        {
            lock (_lock)
            {
                return _offset;
            }
        }
    }

    public DateTime Advance(TimeSpan delta)
    {
        lock (_lock)
        {
            _offset = _offset.Add(delta);
            return DateTime.UtcNow.Add(_offset);
        }
    }

    public DateTime Reset()
    {
        lock (_lock)
        {
            _offset = TimeSpan.Zero;
            return DateTime.UtcNow;
        }
    }
}
