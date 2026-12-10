using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;

namespace Ambulanzsystem.Api.Auth;

public static class AuthPolicies
{
    public const string AdminOnly = nameof(AdminOnly);
    public const string LeitstelleOrAdmin = nameof(LeitstelleOrAdmin);
    public const string AuthenticatedUser = nameof(AuthenticatedUser);
    public const string TriageWrite = nameof(TriageWrite);
    public const string LagebildRead = nameof(LagebildRead);

    public static void AddAmbulanzsystemPolicies(this AuthorizationOptions options)
    {
        options.AddPolicy(AdminOnly, p => p
            .RequireClaim(TokenTypes.ClaimType, TokenTypes.Admin)
            .RequireAssertion(PasswordChangeGateAllows));

        options.AddPolicy(LeitstelleOrAdmin, p => p
            .RequireClaim(TokenTypes.ClaimType, TokenTypes.Admin, TokenTypes.Leitstelle)
            .RequireAssertion(PasswordChangeGateAllows));

        options.AddPolicy(AuthenticatedUser, p => p
            .RequireClaim(TokenTypes.ClaimType, TokenTypes.Admin, TokenTypes.Leitstelle, TokenTypes.User)
            .RequireAssertion(PasswordChangeGateAllows));

        options.AddPolicy(TriageWrite, p => p
            .RequireClaim(TokenTypes.ClaimType, TokenTypes.Admin, TokenTypes.Leitstelle, TokenTypes.User, TokenTypes.Qr)
            .RequireAssertion(PasswordChangeGateAllows));

        // Lagebild (situation room): scene-wide patient list, teams and the realtime hub. Open to
        // every human account as before, but to QR sessions only when their login code is marked
        // "Leitstelle" (T-17). Triage, intake and protocol endpoints stay on TriageWrite.
        options.AddPolicy(LagebildRead, p => p
            .RequireClaim(TokenTypes.ClaimType, TokenTypes.Admin, TokenTypes.Leitstelle, TokenTypes.User, TokenTypes.Qr)
            .RequireAssertion(ctx => ctx.User.TokenType() != TokenTypes.Qr
                || ctx.User.HasClaim(TokenTypes.QrLeitstelleClaimType, "true"))
            .RequireAssertion(PasswordChangeGateAllows));

        // Several controllers use a bare [Authorize] (no Policy=) which routes through
        // DefaultPolicy, not one of the named policies above — the gate has to cover that path too
        // or it's trivially bypassed. Rebuilt from the existing default so RequireAuthenticatedUser
        // is preserved, not replaced.
        options.DefaultPolicy = new AuthorizationPolicyBuilder(options.DefaultPolicy)
            .RequireAssertion(PasswordChangeGateAllows)
            .Build();
    }

    // Denies only when the live-checked requires_password_change claim (set per-request by
    // SecurityStampValidation, never trusted from the JWT itself) is present and the target action
    // isn't explicitly marked as reachable while a change is pending (see
    // AllowPendingPasswordChangeAttribute): change-password, logout, self-cancel, validate-token.
    private static bool PasswordChangeGateAllows(AuthorizationHandlerContext ctx)
    {
        if (!ctx.User.HasClaim(TokenTypes.RequiresPasswordChangeClaimType, "true"))
        {
            return true;
        }

        var endpoint = ctx.Resource as Endpoint ?? (ctx.Resource as HttpContext)?.GetEndpoint();
        return endpoint?.Metadata.GetMetadata<AllowPendingPasswordChangeAttribute>() is not null;
    }
}
