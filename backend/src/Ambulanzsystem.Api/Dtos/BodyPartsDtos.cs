namespace Ambulanzsystem.Api.Dtos;

// Read the stored dictionary verbatim: historical keys and absent regions carry information.
public record BodyPartsResponse(int Idpatient, Dictionary<string, int> BodyParts, DateTime UpdatedAt);

public record ToggleBodyPartRequest(int Idpatient, string BodyPartId, bool IsClicked);
