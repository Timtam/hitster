import { Helmet } from "@dr.pogodin/react-helmet"
import { useEffect, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import BsForm from "react-bootstrap/Form"
import { useTranslation } from "react-i18next"
import { Form, useActionData, useNavigation } from "react-router"
import Error from "../error"
import { getResponseMessage } from "../utils"

/** the number of seconds the server asks to wait after too many failed logins */
function getRetryAfter(body: string): number | null {
    try {
        const seconds: unknown = JSON.parse(body)?.retry_after

        if (typeof seconds === "number" && seconds > 0) return seconds
    } catch {
        // not JSON
    }

    return null
}

export default function Login() {
    const response = useActionData() as {
        success: boolean
        message: string
    }
    // the answer of the previous attempt is outdated while a new one is on its way
    const submitting = useNavigation().state !== "idle"
    // set right away, the state above only follows with the next rendering
    const submitted = useRef(false)
    const [username, setUsername] = useState("")
    const [password, setPassword] = useState("")
    const { t } = useTranslation()
    const failed = response?.success === false && !submitting
    const retryAfter = failed ? getRetryAfter(response.message) : null

    // a finished attempt allows the next one
    useEffect(() => {
        if (!submitting) submitted.current = false
    }, [response, submitting])

    return (
        <>
            <Helmet>
                <title>{t("login")} - Hitster</title>
            </Helmet>
            <Error
                text={
                    !failed
                        ? undefined
                        : retryAfter !== null
                          ? t("loginBlocked", {
                                count: Math.ceil(retryAfter / 60),
                            })
                          : getResponseMessage(
                                response.message,
                                t("serverError"),
                            )
                }
            />
            <Form
                method="post"
                onSubmit={(e) => {
                    if (submitting || submitted.current) e.preventDefault()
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
                <Button
                    variant="primary"
                    type="submit"
                    // not disabled while submitting, that would drop the focus
                    className={submitting ? "disabled" : undefined}
                    aria-disabled={submitting}
                    disabled={username.length === 0 || password.length === 0}
                >
                    {t("login")}
                </Button>
            </Form>
        </>
    )
}
