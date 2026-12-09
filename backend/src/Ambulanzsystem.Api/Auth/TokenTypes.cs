using Ambulanzsystem.Api.Domain;

namespace Ambulanzsystem.Api.Auth;

// The JWT `type` claim value — four distinct values so a QR-scanner session can never be
// mistaken for an authenticated human user (recreation spec §2.4).
public static class TokenTypes
{
    public const string Admin = "admin";
    public const string Leitstelle = "leitstelle";
    public const string User = "user";
    public const string Qr = "qr";

    public static string? For(Role role) => role switch
    {
        Role.Admin => Admin,
        Role.Leitstelle => Leitstelle,
        Role.Responder => User,
        _ => null,
    };

    public const string ClaimType = "type";
    public const string SecurityStampClaimType = "security_stamp";
    public const string SceneIdClaimType = "scene_id";
    public const string DevPasswordChangeBypassClaimType = "dev_password_change_bypass";

    // Present (value "true") only on QR tokens issued for a login code marked "Leitstelle".
    // Grants the LagebildRead policy; SessionValidator rejects a token whose claim disagrees
    // with the code's IsLeitstelle column.
    public const string QrLeitstelleClaimType = "qr_leitstelle";

    // Added to the principal (not the JWT itself — recomputed live on every request by
    // SecurityStampValidation) while a forced password change is pending.
    public const string RequiresPasswordChangeClaimType = "requires_password_change";
}
