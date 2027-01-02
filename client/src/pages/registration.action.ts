import type { ActionFunction } from "react-router"

export type RegistrationAnswer =
    | { success: true; message: string }
    | {
          success: false
          message: string
          /** tells the answers of several attempts apart */
          attempt: number
      }

let attempts = 0

const action: ActionFunction = async function ({ request }) {
    const formData = await request.formData()
    const res = await fetch("/api/users/register", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            username: formData.get("username"),
            password: formData.get("password"),
            altcha_token: formData.get("altchaToken"),
        }),
    })

    if (res.status === 200)
        return { success: true, message: "" } satisfies RegistrationAnswer
    return {
        success: false,
        message: await res.text(),
        attempt: ++attempts,
    } satisfies RegistrationAnswer
}

export default action
