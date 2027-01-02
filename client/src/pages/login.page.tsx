import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import { useCallback, useEffect, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import BsForm from "react-bootstrap/Form"
import { useTranslation } from "react-i18next"
import { Form, Link, useActionData, useNavigation } from "react-router"
import type { CaptchaWidget } from "../captcha"
import Error from "../error"
import { Events, NotificationData } from "../events"
import FA from "../focus-anchor"
import { useRepeatedAttempt } from "../hooks"
import PasswordInput from "../password-input"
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
    const [repeatedAttempt, attemptSent, enterKeyDown] = useRepeatedAttempt()
    const [username, setUsername] = useState("")
    const [password, setPassword] = useState("")
    const { t } = useTranslation()
    const failed = response?.success === false && !submitting
    const refusal =
        response?.success === false ? getLoginRefusal(response.message) : null
    // A solution is only accepted once, so an attempt that came with one needs a new one as well.
    // Not while this address has to wait: the server doesn't even look at a captcha then.
    const needsCaptcha =
        refusal !== null &&
        refusal.retryAfter === null &&
        (refusal.captchaRequired || response?.usedCaptcha === true)
    // every answer gets a captcha of its own
    const captcha = needsCaptcha ? (response?.attempt ?? null) : null
    // the captcha that got solved
    const [solved, setSolved] = useState<number | null>(null)
    // cannot log in right now, but stays focusable
    const waiting = submitting || (captcha !== null && solved !== captcha)
    // the captcha that gave up
    const [gaveUp, setGaveUp] = useState<number | null>(null)
    // Login gives a captcha that gave up another try, so it must not look out of order then
    const unavailable = waiting && (submitting || gaveUp !== captcha)
    // whether logging in was tried with an empty field, which makes the field say so
    const [complain, setComplain] = useState(false)
    const usernameField = useRef<HTMLInputElement | null>(null)
    const passwordField = useRef<HTMLInputElement | null>(null)

    // a finished attempt allows the next one
    useEffect(() => {
        if (!submitting) submitted.current = false
    }, [response, submitting])

    // What was said about the captcha last. The button starts and stops working without
    // anything visible moving to it, but nothing has to be said twice in a row: the widget
    // replaces its solution every few minutes.
    const said = useRef<"solved" | "failed" | null>(null)
    const say = useCallback(
        (what: "solved" | "failed", toast: boolean = false) => {
            if (said.current === what) return

            said.current = what
            EventManager.publish(Events.notification, {
                text: t(
                    what === "solved"
                        ? "loginCaptchaSolved"
                        : "loginCaptchaFailed",
                ),
                // spoken only unless asked for, the widget shows how far it is itself
                toast,
            } satisfies NotificationData)
        },
        [t],
    )

    // the captcha on the page right now, none once it is gone or the page was left
    const shown = useRef<number | null>(null)

    useEffect(() => {
        // a new captcha
        said.current = null
        shown.current = captcha

        return () => {
            shown.current = null
        }
    }, [captcha])

    useEffect(() => {
        if (captcha !== null)
            import("altcha").catch(() => {
                // the answer may come long after this captcha or the whole page is gone
                if (shown.current !== captcha) return

                setGaveUp(captcha)
                // without the code of the widget nothing else on the page shows it
                say("failed", true)
            })
    }, [captcha, say])

    // the widget only takes this kind of reference
    const widget = useRef<CaptchaWidget | null>(null)
    const button = useRef<HTMLButtonElement | null>(null)

    useEffect(() => {
        const element = widget.current

        if (captcha === null || element === null) return

        const onStateChange = (e: Event) => {
            const state: unknown = (e as CustomEvent).detail?.state

            // the solution expires, so follow every change
            setSolved(state === "verified" ? captcha : null)
            setGaveUp(state === "error" || state === "expired" ? captcha : null)

            // another try may fail aloud again, also one started with the checkbox of the widget
            if (state === "verifying" && said.current === "failed")
                said.current = null

            if (state === "verified") say("solved")
            // the widget gives up without saying so and doesn't try again on its own
            else if (state === "error" || state === "expired") say("failed")
        }

        element.addEventListener("statechange", onStateChange)

        return () => element.removeEventListener("statechange", onStateChange)
    }, [captcha, say])

    return (
        <>
            <Helmet>
                <title>{t("login")} - Hitster</title>
            </Helmet>
            <div className="account-form">
                <FA>
                    <h2>{t("login")}</h2>
                </FA>
                <p>{t("accountHint")}</p>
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
                    // The page decides itself when the form may be sent. The browser would stop at
                    // the checkbox of the captcha otherwise, move the focus there, and the widget
                    // would answer with a dialog.
                    noValidate
                    onKeyDown={(e) => {
                        if (e.key !== "Enter") return

                        // a key that is held down is one attempt, not thirty a second
                        if (e.repeat) e.preventDefault()
                        enterKeyDown(e.repeat)
                    }}
                    onSubmit={(e) => {
                        // The same for the repeats a screen reader hands on as key presses.
                        // Asked first, so that every one of them counts.
                        if (repeatedAttempt()) {
                            e.preventDefault()
                            return
                        }

                        // The browser doesn't check the form, so the page names what is missing
                        // itself: the first empty field gets the focus and says so. What counts is
                        // what the fields hold, a browser may fill them in without telling the page.
                        const missing =
                            submitting || submitted.current
                                ? null
                                : (usernameField.current?.value ?? username) ===
                                    ""
                                  ? usernameField
                                  : (passwordField.current?.value ??
                                          password) === ""
                                    ? passwordField
                                    : null

                        if (missing !== null) {
                            e.preventDefault()
                            setComplain(true)

                            // A field that has the focus already isn't read again when it gets
                            // the focus, so what it is missing has to be said.
                            if (document.activeElement === missing.current)
                                EventManager.publish(Events.notification, {
                                    text: t("requiredField"),
                                    toast: false,
                                } satisfies NotificationData)
                            else missing.current?.focus()
                        } else if (waiting || submitted.current) {
                            e.preventDefault()

                            if (submitting || captcha === null) return

                            // a captcha that isn't being solved gets another try
                            const state = widget.current?.getState?.()

                            if (state === undefined) {
                                // the code of the widget didn't even arrive
                                said.current = null
                                import("altcha").catch(() => {
                                    if (shown.current === captcha)
                                        say("failed", true)
                                })
                            } else if (
                                state !== "verifying" &&
                                state !== "verified"
                            ) {
                                said.current = null
                                void widget.current?.verify?.()
                            }
                        } else {
                            submitted.current = true
                            // whatever its key still brings is no further login
                            attemptSent()

                            // The answer replaces the captcha, the focus must not disappear with
                            // it. It cannot get back in before the answer is there.
                            if (
                                widget.current?.contains(document.activeElement)
                            )
                                button.current?.focus()
                        }
                    }}
                >
                    <BsForm.Group controlId="basicFormUsername">
                        <BsForm.Label>{t("username")}</BsForm.Label>
                        <BsForm.Control
                            ref={usernameField}
                            type="text"
                            name="username"
                            required
                            autoComplete="username"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            value={username}
                            isInvalid={complain && username === ""}
                            aria-invalid={complain && username === ""}
                            aria-describedby={
                                complain && username === ""
                                    ? "basicFormUsername-error"
                                    : undefined
                            }
                            onChange={(evt) => setUsername(evt.target.value)}
                        />
                        {complain && username === "" ? (
                            <BsForm.Control.Feedback
                                type="invalid"
                                id="basicFormUsername-error"
                            >
                                {t("requiredField")}
                            </BsForm.Control.Feedback>
                        ) : null}
                    </BsForm.Group>
                    <PasswordInput
                        id="formBasicPassword"
                        name="password"
                        label={t("password")}
                        autoComplete="current-password"
                        value={password}
                        error={
                            complain && password === ""
                                ? t("requiredField")
                                : undefined
                        }
                        inputRef={passwordField}
                        onChange={setPassword}
                    />
                    {captcha !== null ? (
                        // A new one for every answer, the widget itself doesn't take a key. Nothing
                        // in it takes the focus while the answer that replaces it is on its way.
                        <div key={captcha} inert={submitting}>
                            <altcha-widget
                                ref={widget}
                                challengeurl="/api/altcha"
                                name="altchaToken"
                                // starts solving right away
                                auto="onload"
                            />
                        </div>
                    ) : null}
                    <Button
                        ref={button}
                        variant="primary"
                        type="submit"
                        // not disabled while waiting, that would drop the focus
                        className={unavailable ? "disabled" : undefined}
                        aria-disabled={unavailable}
                    >
                        {t("login")}
                    </Button>
                </Form>
                <p className="mt-3">
                    {t("noAccountYet")}{" "}
                    <Link to="/register">{t("register")}</Link>
                </p>
            </div>
        </>
    )
}
