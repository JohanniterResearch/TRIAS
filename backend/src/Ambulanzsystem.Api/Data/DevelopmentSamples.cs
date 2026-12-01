namespace Ambulanzsystem.Api.Data;

// Stable provenance of the explicitly enabled development seed; never used to classify by name alone.
public static class DevelopmentSamples
{
    public const string SceneName = "Demo-Event Wien";
    public const string SceneDescription = "Seeded demo scene for local development.";
    public static readonly (string Color, double Latitude, double Longitude)[] Patients =
    [
        ("rot", 48.2082, 16.3738),
        ("gelb", 48.2100, 16.3700),
        ("gruen", 48.2050, 16.3750),
        ("schwarz", 48.2000, 16.3800),
    ];
}
