import type { ActionFunction } from "react-router"
import { redirect } from "react-router"

export interface LoginFailure {
    success: false
    message: string
    /** tells the answers of several attempts apart */
    attempt: number
    /** whether the attempt came with the solution of a captcha, which the server only accepts once */
    usedCaptcha: boolean
}

let attempts = 0

const action: ActionFunction = async ({ request }) => {
    const formData = await request.formData()
    // only there after the server asked for a captcha
    const altchaToken = formData.get("altchaToken")
    const usedCaptcha = typeof altchaToken === "string" && altchaToken !== ""
    const res = await fetch("/api/users/login", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            username: formData.get("username"),
            password: formData.get("password"),
            altcha_token: usedCaptcha ? altchaToken : undefined,
        }),
    })

    if (res.status === 200) return redirect("/")
    return {
        success: false,
        message: await res.text(),
        attempt: ++attempts,
        usedCaptcha,
    } satisfies LoginFailure
}

export default action
