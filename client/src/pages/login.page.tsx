import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import { Fragment, useEffect, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import BsForm from "react-bootstrap/Form"
import { useTranslation } from "react-i18next"
import { Form, useActionData, useNavigation } from "react-router"
import Error from "../error"
import { Events, NotificationData } from "../events"
import { getResponseMessage } from "../utils"
import type { LoginFailure } from "./login.action"

/** what the server tells about a refused login besides its message */
function getLoginRefusal(body: string): {
    /** the number of seconds to wait after too many failed logins from here */
    retryAfter: number | null
    /** after too many failed logins for the account, the next one takes a captcha */
    captchaRequired: boolean
} {
    try {
        const answer: unknown = JSON.parse(body)

        if (typeof answer === "object" && answer !== null) {
            const { retry_after: seconds, captcha_required: captcha } =
                answer as Record<string, unknown>

            return {
                retryAfter:
                    typeof seconds === "number" && seconds > 0 ? seconds : null,
                captchaRequired: captcha === true,
            }
        }
    } catch {
        // not JSON
    }

    return { retryAfter: null, captchaRequired: false }
}

export default function Login() {
    const response = useActionData() as LoginFailure | undefined
    // the answer of the previous attempt is outdated while a new one is on its way
    const submitting = useNavigation().state !== "idle"
    // set right away, the state above only follows with the next rendering
    const submitted = useRef(false)
    const [username, setUsername] = useState("")
    const [password, setPassword] = useState("")
    const { t } = useTranslation()
    const failed = response?.success === false && !submitting
    const refusal =
        response?.success === false ? getLoginRefusal(response.message) : null
    // A solution is only accepted once, so an attempt that came with one needs a new one as well.
    const needsCaptcha =
        refusal !== null &&
        (refusal.captchaRequired || response?.usedCaptcha === true)
    // every answer gets a captcha of its own
    const captcha = needsCaptcha ? (response?.attempt ?? null) : null
    // the captcha that got solved
    const [solved, setSolved] = useState<number | null>(null)
    // cannot log in right now, but stays focusable
    const waiting = submitting || (captcha !== null && solved !== captcha)

    // a finished attempt allows the next one
    useEffect(() => {
        if (!submitting) submitted.current = false
    }, [response, submitting])

    useEffect(() => {
        if (captcha !== null) void import("altcha")
    }, [captcha])

    // the widget only takes this kind of reference
    const widget = useRef<HTMLElement | null>(null)

    useEffect(() => {
        const element = widget.current

        if (captcha === null || element === null) return

        const onStateChange = (e: Event) => {
            // the solution expires, so follow every change
            if ((e as CustomEvent).detail?.state === "verified") {
                setSolved(captcha)
                // the button works again without anything visible moving to it
                EventManager.publish(Events.notification, {
                    text: t("loginCaptchaSolved"),
                    toast: false,
                } satisfies NotificationData)
            } else setSolved(null)
        }

        element.addEventListener("statechange", onStateChange)

        return () => element.removeEventListener("statechange", onStateChange)
    }, [captcha, t])

    return (
        <>
            <Helmet>
                <title>{t("login")} - Hitster</title>
            </Helmet>
            <Error
                text={
                    !failed || refusal === null
                        ? undefined
                        : refusal.retryAfter !== null
                          ? t("loginBlocked", {
                                count: Math.ceil(refusal.retryAfter / 60),
                            })
                          : refusal.captchaRequired
                            ? t("loginCaptchaRequired")
                            : getResponseMessage(
                                  response.message,
                                  t("serverError"),
                              )
                }
            />
            <Form
                method="post"
                onSubmit={(e) => {
                    if (waiting || submitted.current) e.preventDefault()
                    else submitted.current = true
                }}
            >
                <BsForm.Group controlId="basicFormUsername">
                    <BsForm.Label>{t("username")}</BsForm.Label>
                    <BsForm.Control
                        type="input"
                        name="username"
                        placeholder={t("username")}
                        value={username}
                        onChange={(evt) => setUsername(evt.target.value)}
                    />
                </BsForm.Group>
                <BsForm.Group controlId="formBasicPassword">
                    <BsForm.Label>{t("password")}</BsForm.Label>
                    <BsForm.Control
                        type="password"
                        name="password"
                        placeholder={t("password")}
                        value={password}
                        onChange={(evt) => setPassword(evt.target.value)}
                    />
                </BsForm.Group>
                {captcha !== null ? (
                    // a new one for every answer, the widget itself doesn't take a key
                    <Fragment key={captcha}>
                        <altcha-widget
                            ref={widget}
                            challengeurl="/api/altcha"
                            name="altchaToken"
                            // starts solving right away
                            auto="onload"
                        />
                    </Fragment>
                ) : null}
                <Button
                    variant="primary"
                    type="submit"
                    // not disabled while waiting, that would drop the focus
                    className={waiting ? "disabled" : undefined}
                    aria-disabled={waiting}
                    disabled={username.length === 0 || password.length === 0}
                >
                    {t("login")}
                </Button>
            </Form>
        </>
    )
}
