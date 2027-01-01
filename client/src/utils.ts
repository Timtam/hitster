export const RE_YOUTUBE =
    /(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/i

export function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message
    if (typeof error === "string") return error
    if (
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
    ) {
        return error.message
    }

    return "Unknown error"
}

/** the message of an API response, or the fallback if the response isn't what the server sends, e.g. when a proxy answers */
export function getResponseMessage(body: string, fallback: string): string {
    try {
        const message: unknown = JSON.parse(body)?.message

        if (typeof message === "string" && message !== "") return message
    } catch {
        // not JSON
    }

    return fallback
}
