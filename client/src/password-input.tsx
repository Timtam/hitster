import { type Ref, useState } from "react"
import Button from "react-bootstrap/Button"
import Form from "react-bootstrap/Form"
import InputGroup from "react-bootstrap/InputGroup"
import { useTranslation } from "react-i18next"
import { BsEye, BsEyeSlash } from "react-icons/bs"

/**
 * A field for a password with its label and a button that shows what was typed. The button
 * keeps its name and tells through its state whether the password is shown.
 */
export default function PasswordInput({
    id,
    name,
    label,
    value,
    autoComplete,
    error,
    inputRef,
    onChange,
    onBlur,
}: {
    id: string
    /** without a name the field isn't sent with the form */
    name?: string
    label: string
    value: string
    autoComplete: "current-password" | "new-password"
    /** what is wrong with the password, if something is */
    error?: string
    inputRef?: Ref<HTMLInputElement>
    onChange: (value: string) => void
    onBlur?: () => void
}) {
    const { t } = useTranslation()
    const [shown, setShown] = useState(false)

    return (
        <Form.Group controlId={id}>
            <Form.Label>{label}</Form.Label>
            {/* Bootstrap takes the last child for the error text as soon as the group says it has one */}
            <InputGroup hasValidation={error !== undefined}>
                <Form.Control
                    ref={inputRef}
                    type={shown ? "text" : "password"}
                    name={name}
                    required
                    autoComplete={autoComplete}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={value}
                    isInvalid={error !== undefined}
                    aria-invalid={error !== undefined}
                    aria-describedby={
                        error !== undefined ? `${id}-error` : undefined
                    }
                    onChange={(e) => onChange(e.currentTarget.value)}
                    onBlur={onBlur}
                />
                <Button
                    variant="outline-secondary"
                    aria-label={t("showPassword")}
                    aria-pressed={shown}
                    title={t("showPassword")}
                    onClick={() => setShown((s) => !s)}
                >
                    {shown ? (
                        <BsEyeSlash aria-hidden={true} />
                    ) : (
                        <BsEye aria-hidden={true} />
                    )}
                </Button>
                {error !== undefined ? (
                    <Form.Control.Feedback type="invalid" id={`${id}-error`}>
                        {error}
                    </Form.Control.Feedback>
                ) : null}
            </InputGroup>
        </Form.Group>
    )
}
