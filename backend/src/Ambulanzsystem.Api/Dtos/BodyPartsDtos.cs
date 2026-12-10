using System.Text.Json.Serialization;

namespace Ambulanzsystem.Api.Dtos;

// Read the stored dictionary verbatim: historical keys and absent regions carry information.
public record BodyPartsResponse(int Idpatient, Dictionary<string, int> BodyParts, DateTime UpdatedAt,
    BodyPartWriteResult? WriteResult = null);

public record BodyPartWriteResult(string Outcome, string? ConflictReason, string BodyPartId, int ServerValue);

public record ToggleBodyPartRequest(int Idpatient, string BodyPartId, bool IsClicked,
    // Omit an absent time from the checksum to preserve pre-timestamp processed orders.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTime? ClientUpdatedAt = null);
