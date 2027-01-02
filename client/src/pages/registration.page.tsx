import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import { useEffect, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import BsForm from "react-bootstrap/Form"
import Spinner from "react-bootstrap/Spinner"
import { useTranslation } from "react-i18next"
import { Form, useActionData, useNavigation } from "react-router"
import { useContext } from "../context"
import Error from "../error"
import { Events, NotificationData } from "../events"
import FA from "../focus-anchor"
import { getResponseMessage } from "../utils"

export default function Registration() {
    const { user } = useContext()
    const response = useActionData() as {
        success: boolean
        message: string
    }
    // the answer of the previous attempt is outdated while a new one is on its way
    const submitting = useNavigation().state !== "idle"
    // set right away, the state above only follows with the next rendering
    const submitted = useRef(false)
    const [username, setUsername] = useState(user?.name ?? "")
    const [password, setPassword] = useState("")
    const [passwordRepetition, setPasswordRepetition] = useState("")
    const { t } = useTranslation()
    const [altchaVerified, setAltchaVerified] = useState(false)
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

        // Listen for Altcha verification
        const interval = setInterval(() => {
            const widget = document.querySelector("altcha-widget")
            if (widget) {
                widget.addEventListener("statechange", (e) => {
                    // the verification expires, so follow every change
                    // @ts-expect-error event type not typed
                    setAltchaVerified(e.detail.state === "verified")
                })
                clearInterval(interval)
            }
        }, 100)

        return () => clearInterval(interval)
    }, [setAltchaVerified])

    return (
        <>
            <Helmet>
                <title>{t("register")} - Hitster</title>
            </Helmet>
            <FA>
                <h2>{t("register")}</h2>
            </FA>
            {response && response.success === true ? (
                <p>{t("registrationSuccessful")}</p>
            ) : available === false ? (
                <p>{t("registrationDisabled")}</p>
            ) : available === null ? (
                <Spinner animation="border" role="status">
                    <span className="visually-hidden">{t("loading")}</span>
                </Spinner>
            ) : (
                <>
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
                        onSubmit={(e) => {
                            if (submitting || submitted.current)
                                e.preventDefault()
                            else submitted.current = true
                        }}
                    >
                        <BsForm.Group controlId="basicFormUsername">
                            <BsForm.Label>{t("username")}</BsForm.Label>
                            <BsForm.Control
                                type="text"
                                name="username"
                                required
                                autoComplete="username"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                value={username}
                                onChange={(evt) =>
                                    setUsername(evt.target.value)
                                }
                            />
                        </BsForm.Group>
                        <BsForm.Group controlId="formBasicPassword">
                            <BsForm.Label>{t("password")}</BsForm.Label>
                            <BsForm.Control
                                type="password"
                                name="password"
                                required
                                autoComplete="new-password"
                                value={password}
                                onChange={(evt) =>
                                    setPassword(evt.target.value)
                                }
                            />
                        </BsForm.Group>
                        <BsForm.Group controlId="formBasicPasswordRepeat">
                            <BsForm.Label>{t("repeatPassword")}</BsForm.Label>
                            <BsForm.Control
                                type="password"
                                required
                                autoComplete="new-password"
                                value={passwordRepetition}
                                onChange={(evt) =>
                                    setPasswordRepetition(evt.target.value)
                                }
                            />
                        </BsForm.Group>
                        <altcha-widget
                            challengeurl="/api/altcha"
                            name="altchaToken"
                            auto="onfocus"
                        />
                        <Button
                            variant="primary"
                            type="submit"
                            // not disabled while submitting, that would drop the focus
                            className={submitting ? "disabled" : undefined}
                            aria-disabled={submitting}
                            disabled={
                                !altchaVerified ||
                                username.trim().length === 0 ||
                                password.length === 0 ||
                                password !== passwordRepetition
                            }
                        >
                            {t("register")}
                        </Button>
                    </Form>
                </>
            )}
        </>
    )
}
