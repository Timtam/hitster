import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import { useEffect, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import BsForm from "react-bootstrap/Form"
import Spinner from "react-bootstrap/Spinner"
import { useTranslation } from "react-i18next"
import { Form, Link, useActionData, useNavigation } from "react-router"
import type { CaptchaWidget } from "../captcha"
import { useContext } from "../context"
import Error from "../error"
import { Events, NotificationData } from "../events"
import FA from "../focus-anchor"
import { useRepeatedAttempt } from "../hooks"
import PasswordInput from "../password-input"
import { getResponseMessage } from "../utils"
import type { RegistrationAnswer } from "./registration.action"

export default function Registration() {
    const { user } = useContext()
    const response = useActionData() as RegistrationAnswer | undefined
    // the answer of the previous attempt is outdated while a new one is on its way
    const submitting = useNavigation().state !== "idle"
    // set right away, the state above only follows with the next rendering
    const submitted = useRef(false)
    const [repeatedAttempt, attemptSent, enterKeyDown] = useRepeatedAttempt()
    const [username, setUsername] = useState(user?.name ?? "")
    const [password, setPassword] = useState("")
    const [passwordRepetition, setPasswordRepetition] = useState("")
    const { t } = useTranslation()
    // A solution is only accepted once, whatever the server answers to the attempt that came
    // with it. So every answer gets a captcha of its own.
    const captcha = response?.success === false ? response.attempt : 0
    // the captcha that got solved
    const [solved, setSolved] = useState<number | null>(null)
    const altchaVerified = solved === captcha
    // cannot register right now, but stays focusable
    const waiting = submitting || !altchaVerified
    // whether registering was tried with a field that is empty or wrong, which makes it say so
    const [complain, setComplain] = useState(false)
    // nothing is said about a repetition that is still being typed for the first time
    const [leftRepetition, setLeftRepetition] = useState(false)
    const usernameField = useRef<HTMLInputElement | null>(null)
    const passwordField = useRef<HTMLInputElement | null>(null)
    const repetitionField = useRef<HTMLInputElement | null>(null)
    const widget = useRef<CaptchaWidget | null>(null)
    const button = useRef<HTMLButtonElement | null>(null)
    const repetitionError =
        complain && passwordRepetition === ""
            ? t("requiredField")
            : (complain || leftRepetition) &&
                passwordRepetition !== "" &&
                passwordRepetition !== password
              ? t("passwordMismatch")
              : undefined
    // unknown until the server answered
    const [available, setAvailable] = useState<boolean | null>(null)

    // a finished attempt allows the next one
    useEffect(() => {
        if (!submitting) submitted.current = false
    }, [response, submitting])

    // without a key for the captcha, the server refuses every registration
    useEffect(() => {
        let cancelled = false
        const controller = new AbortController()
        // don't leave the page empty when the server doesn't answer
        const timeout = setTimeout(() => controller.abort(), 5000)

        fetch("/api/altcha", { signal: controller.signal })
            .then((res) => res.status !== 204)
            // show the form if the server cannot be reached right now
            .catch(() => true)
            .then((a) => {
                clearTimeout(timeout)
                if (!cancelled) setAvailable(a)
            })

        return () => {
            cancelled = true
            clearTimeout(timeout)
            controller.abort()
        }
    }, [])

    const succeeded = response?.success === true
    const heading = useRef<HTMLElement | null>(null)
    // once is enough here as well
    const saidSuccess = useRef(false)

    useEffect(() => {
        if (!succeeded || saidSuccess.current) return

        saidSuccess.current = true
        EventManager.publish(Events.notification, {
            text: t("registrationSuccessful"),
            // it is on the page already
            toast: false,
        } satisfies NotificationData)

        // The form is gone, and the focus went with its button. It continues at the heading,
        // unless it is somewhere else on the page by now.
        if (
            document.activeElement === null ||
            document.activeElement === document.body
        )
            heading.current?.focus()
    }, [succeeded, t])

    // The hint shows up without moving the focus, so say it as well.
    // Once is enough, changing the language must not repeat it.
    const announced = useRef(false)

    useEffect(() => {
        if (available === false && !announced.current) {
            announced.current = true
            EventManager.publish(Events.notification, {
                text: t("registrationDisabled"),
                toast: false,
            } satisfies NotificationData)
        }
    }, [available, t])

    useEffect(() => {
        import("altcha")
    }, [])

    useEffect(() => {
        const element = widget.current

        // the captcha is only there while the form is
        if (element === null) return

        const onStateChange = (e: Event) => {
            const state: unknown = (e as CustomEvent).detail?.state

            // the verification expires, so follow every change
            setSolved(state === "verified" ? captcha : null)
        }

        element.addEventListener("statechange", onStateChange)

        return () => element.removeEventListener("statechange", onStateChange)
    }, [captcha, available, succeeded])

    return (
        <>
            <Helmet>
                <title>{t("register")} - Hitster</title>
            </Helmet>
            <div className="account-form">
                <FA ref={heading}>
                    <h2>{t("register")}</h2>
                </FA>
                {succeeded ? (
                    <>
                        <div className="alert alert-success">
                            {t("registrationSuccessful")}
                        </div>
                        <Link to="/" className="btn btn-primary">
                            {t("gameLobby")}
                        </Link>
                    </>
                ) : available === false ? (
                    <p>{t("registrationDisabled")}</p>
                ) : available === null ? (
                    <Spinner animation="border" role="status">
                        <span className="visually-hidden">{t("loading")}</span>
                    </Spinner>
                ) : (
                    <>
                        <p>{t("accountHint")}</p>
                        <Error
                            text={
                                response?.success === false && !submitting
                                    ? getResponseMessage(
                                          response.message,
                                          t("serverError"),
                                      )
                                    : undefined
                            }
                        />
                        <Form
                            method="post"
                            // The page checks the form itself. The browser would stop at the
                            // checkbox of the captcha otherwise and move the focus there.
                            noValidate
                            onKeyDown={(e) => {
                                if (e.key !== "Enter") return

                                // a key that is held down is one attempt, not thirty a second
                                if (e.repeat) e.preventDefault()
                                enterKeyDown(e.repeat)
                            }}
                            onSubmit={(e) => {
                                // The same for the repeats a screen reader hands on as key
                                // presses. Asked first, so that every one of them counts.
                                if (
                                    repeatedAttempt() ||
                                    submitting ||
                                    submitted.current
                                ) {
                                    e.preventDefault()
                                    return
                                }

                                // what counts is what the fields hold, a password manager may
                                // fill them in without telling the page
                                const name =
                                    usernameField.current?.value ?? username
                                const first =
                                    passwordField.current?.value ?? password
                                const second =
                                    repetitionField.current?.value ??
                                    passwordRepetition
                                // the first field that is empty or wrong gets the focus and says so
                                const wrong =
                                    name.trim() === ""
                                        ? usernameField
                                        : first === ""
                                          ? passwordField
                                          : second !== first
                                            ? repetitionField
                                            : null

                                if (wrong !== null) {
                                    e.preventDefault()
                                    setComplain(true)

                                    // A field that has the focus already isn't read again when
                                    // it gets the focus, so what is wrong with it has to be said.
                                    if (
                                        document.activeElement === wrong.current
                                    )
                                        EventManager.publish(
                                            Events.notification,
                                            {
                                                text:
                                                    wrong === repetitionField &&
                                                    second !== ""
                                                        ? t("passwordMismatch")
                                                        : t("requiredField"),
                                                toast: false,
                                            } satisfies NotificationData,
                                        )
                                    else wrong.current?.focus()
                                } else if (!altchaVerified) {
                                    e.preventDefault()

                                    // a captcha that isn't being solved gets another try
                                    const state = widget.current?.getState?.()

                                    if (
                                        state !== undefined &&
                                        state !== "verifying" &&
                                        state !== "verified"
                                    )
                                        void widget.current?.verify?.()

                                    // the button looks out of order, so say why it is
                                    EventManager.publish(Events.notification, {
                                        text: t("registrationCaptchaPending"),
                                        toast: false,
                                    } satisfies NotificationData)
                                } else {
                                    submitted.current = true
                                    // whatever its key still brings is no further registration
                                    attemptSent()

                                    // A refusal replaces the captcha, the focus must not disappear
                                    // with it. It cannot get back in before the answer is there.
                                    if (
                                        widget.current?.contains(
                                            document.activeElement,
                                        )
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
                                    isInvalid={
                                        complain && username.trim() === ""
                                    }
                                    aria-invalid={
                                        complain && username.trim() === ""
                                    }
                                    aria-describedby={
                                        complain && username.trim() === ""
                                            ? "basicFormUsername-error"
                                            : undefined
                                    }
                                    onChange={(evt) =>
                                        setUsername(evt.target.value)
                                    }
                                />
                                {complain && username.trim() === "" ? (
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
                                autoComplete="new-password"
                                value={password}
                                error={
                                    complain && password === ""
                                        ? t("requiredField")
                                        : undefined
                                }
                                inputRef={passwordField}
                                onChange={setPassword}
                            />
                            <PasswordInput
                                id="formBasicPasswordRepeat"
                                label={t("repeatPassword")}
                                autoComplete="new-password"
                                value={passwordRepetition}
                                error={repetitionError}
                                inputRef={repetitionField}
                                onChange={setPasswordRepetition}
                                onBlur={() => setLeftRepetition(true)}
                            />
                            {/* A new one for every answer, the widget itself doesn't take a key.
                                Nothing in it takes the focus while the answer is on its way. */}
                            <div key={captcha} inert={submitting}>
                                <altcha-widget
                                    ref={widget}
                                    challengeurl="/api/altcha"
                                    name="altchaToken"
                                    // The first one waits until somebody enters the form. Whoever
                                    // got an answer is at it already, so the next one starts
                                    // solving right away.
                                    auto={captcha === 0 ? "onfocus" : "onload"}
                                />
                            </div>
                            <Button
                                ref={button}
                                variant="primary"
                                type="submit"
                                // Never disabled: that would drop the focus, and the button
                                // would come and go in the order of the tab key.
                                className={waiting ? "disabled" : undefined}
                                aria-disabled={waiting}
                            >
                                {t("register")}
                            </Button>
                        </Form>
                        <p className="mt-3">
                            {t("alreadyRegistered")}{" "}
                            <Link to="/login">{t("login")}</Link>
                        </p>
                    </>
                )}
            </div>
        </>
    )
}
