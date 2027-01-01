import { type ComponentProps, useState } from "react"
import Form from "react-bootstrap/Form"

/**
 * A field for whole numbers that keeps the text somebody typed.
 * Bound to the number itself, the field could neither be empty nor keep a 0 while typing.
 */
export default function NumberInput({
    value,
    onChange,
    onBlur,
    blankZero = false,
    ...props
}: {
    value: number
    /** gets 0 for an empty or invalid field */
    onChange: (value: number) => void
    /** show an empty field instead of a 0 that wasn't typed */
    blankZero?: boolean
} & Omit<ComponentProps<typeof Form.Control>, "value" | "onChange" | "type">) {
    const format = (v: number) => (blankZero && v === 0 ? "" : `${v}`)
    const [text, setText] = useState(format(value))
    const [known, setKnown] = useState(value)

    // the number got changed from outside, e.g. because the form was reset
    if (value !== known) {
        setKnown(value)
        if ((parseInt(text, 10) || 0) !== value) setText(format(value))
    }

    return (
        <Form.Control
            {...props}
            type="number"
            inputMode="numeric"
            value={text}
            onChange={(e) => {
                const typed = e.currentTarget.value

                setText(typed)
                onChange(parseInt(typed, 10) || 0)
            }}
            onBlur={(e) => {
                // show the number that gets saved, e.g. 12 for a typed 12.5
                setText(format(value))
                onBlur?.(e)
            }}
        />
    )
}
