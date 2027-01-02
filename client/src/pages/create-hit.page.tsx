import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import natsort from "natsort"
import {
    type FocusEvent,
    type FormEvent,
    useMemo,
    useRef,
    useState,
} from "react"
import Button from "react-bootstrap/Button"
import Form from "react-bootstrap/Form"
import { useTranslation } from "react-i18next"
import { Navigate, useLoaderData } from "react-router"
import { useImmer } from "use-immer"
import { useContext } from "../context"
import { FullHit, Pack } from "../entities"
import { Events } from "../events"
import FA from "../focus-anchor"
import NumberInput from "../number-input"
import HitService from "../services/hits.service"
import { getErrorMessage, RE_YOUTUBE } from "../utils"

export default function CreateHit() {
    const hitService = useMemo(() => new HitService(), [])
    const sorter = useMemo(() => natsort(), [])
    const { t } = useTranslation()
    const availablePacks = useLoaderData() as Pack[]
    const { user, showError } = useContext()
    const [editingHit, setEditingHit] = useImmer<FullHit>({
        title: "",
        artist: "",
        year: 0,
        belongs_to: "",
        playback_offset: 0,
        yt_id: "",
        packs: [],
    } satisfies FullHit)
    const [youtubeUrl, setYoutubeUrl] = useState("")
    const head = useRef<HTMLElement>(null)
    const isUrlValid = RE_YOUTUBE.test(youtubeUrl)
    const [leftUrl, setLeftUrl] = useState(false)
    const [leftYear, setLeftYear] = useState(false)
    // An empty field is one that still has to be filled in, which it says itself. Wrong
    // is only what somebody entered, and only once they are done entering it.
    const urlWrong = leftUrl && youtubeUrl !== "" && !isUrlValid
    // what the browser cannot read as a number stays in the field, but arrives here as 0
    const [yearUnreadable, setYearUnreadable] = useState(false)
    const yearWrong = leftYear && (editingHit.year < 0 || yearUnreadable)

    return !user?.permissions.write_hits ? (
        <Navigate to="/hits" />
    ) : (
        <>
            <Helmet>
                <title>{t("createHit") + " - Hitster"}</title>
            </Helmet>
            <FA ref={head}>
                <h2>{t("createHit")}</h2>
            </FA>
            <Form onSubmit={(e) => e.preventDefault()}>
                <Form.Group className="mb-2" controlId="hit-title">
                    <Form.Label>{t("title")}</Form.Label>
                    <Form.Control
                        type="text"
                        value={editingHit.title}
                        onChange={(e) => {
                            const title = e.currentTarget.value
                            setEditingHit((h) => {
                                h.title = title
                            })
                        }}
                    />
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-artist">
                    <Form.Label>{t("artist")}</Form.Label>
                    <Form.Control
                        type="text"
                        value={editingHit.artist}
                        onChange={(e) => {
                            const artist = e.currentTarget.value
                            setEditingHit((h) => {
                                h.artist = artist
                            })
                        }}
                    />
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-year">
                    <Form.Label>
                        {t("year")} <span aria-hidden={true}>*</span>
                    </Form.Label>
                    <NumberInput
                        min={1}
                        required
                        aria-invalid={yearWrong}
                        aria-describedby={
                            yearWrong ? "hit-year-error" : undefined
                        }
                        isInvalid={yearWrong}
                        blankZero
                        value={editingHit.year}
                        onChange={(year) =>
                            setEditingHit((h) => {
                                h.year = year
                            })
                        }
                        onInput={(e: FormEvent<HTMLInputElement>) =>
                            setYearUnreadable(e.currentTarget.validity.badInput)
                        }
                        // A browser may clear what it cannot read when the field is left. That is no
                        // input, so ask again.
                        onBlur={(e: FocusEvent<HTMLInputElement>) => {
                            setYearUnreadable(e.currentTarget.validity.badInput)
                            setLeftYear(true)
                        }}
                    />
                    {yearWrong ? (
                        <Form.Control.Feedback
                            type="invalid"
                            id="hit-year-error"
                        >
                            {t("yearInvalid")}
                        </Form.Control.Feedback>
                    ) : null}
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-belongs-to">
                    <Form.Label>{t("belongsTo")}</Form.Label>
                    <Form.Control
                        type="text"
                        value={editingHit.belongs_to}
                        onChange={(e) => {
                            const belongsTo = e.currentTarget.value
                            setEditingHit((h) => {
                                h.belongs_to = belongsTo
                            })
                        }}
                    />
                </Form.Group>
                <fieldset className="mb-2">
                    <legend className="form-label fs-6">
                        {t("pack", { count: 2 })}
                    </legend>
                    <div className="row row-cols-1 row-cols-sm-2 row-cols-lg-3 g-1">
                        {availablePacks
                            .toSorted((a, b) => sorter(a.name, b.name))
                            .map((p) => (
                                <div className="col" key={`pack-${p.id}`}>
                                    <Form.Check
                                        type="checkbox"
                                        label={p.name}
                                        id={`pack-${p.id}`}
                                        checked={editingHit.packs.includes(
                                            p.id,
                                        )}
                                        onChange={() =>
                                            setEditingHit((h) => {
                                                if (h.packs.includes(p.id))
                                                    h.packs.splice(
                                                        h.packs.indexOf(p.id),
                                                        1,
                                                    )
                                                else h.packs.push(p.id)
                                            })
                                        }
                                    />
                                </div>
                            ))}
                    </div>
                </fieldset>
                <Form.Group className="mb-2" controlId="hit-url">
                    <Form.Label>
                        {t("youtubeUrl")} <span aria-hidden={true}>*</span>
                    </Form.Label>
                    <Form.Control
                        type="text"
                        required
                        isInvalid={urlWrong}
                        aria-invalid={urlWrong}
                        aria-describedby={
                            urlWrong ? "hit-url-error" : undefined
                        }
                        onBlur={() => setLeftUrl(true)}
                        value={youtubeUrl}
                        onChange={(e) => {
                            const text = e.currentTarget.value
                            setYoutubeUrl(text)
                            const match = RE_YOUTUBE.exec(text)
                            if (match !== null)
                                setEditingHit((h) => {
                                    h.yt_id = match[1]
                                })
                        }}
                    />
                    {urlWrong ? (
                        <Form.Control.Feedback
                            type="invalid"
                            id="hit-url-error"
                        >
                            {t("youtubeUrlInvalid")}
                        </Form.Control.Feedback>
                    ) : null}
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-offset">
                    <Form.Label>{t("playbackOffset")}</Form.Label>
                    <NumberInput
                        min={0}
                        value={editingHit.playback_offset}
                        onChange={(offset) =>
                            setEditingHit((h) => {
                                h.playback_offset = offset
                            })
                        }
                    />
                </Form.Group>
                <Button
                    // a hit without a year cannot be sorted in
                    disabled={!isUrlValid || editingHit.year < 1}
                    onClick={async () => {
                        try {
                            await hitService.createHit(editingHit)
                            setEditingHit({
                                title: "",
                                artist: "",
                                year: 0,
                                belongs_to: "",
                                playback_offset: 0,
                                yt_id: "",
                                packs: editingHit.packs,
                            } satisfies FullHit)
                            setYoutubeUrl("")
                            setLeftUrl(false)
                            setLeftYear(false)
                            setYearUnreadable(false)
                            head.current?.focus()
                            EventManager.publish(Events.hitCreated)
                        } catch (e) {
                            showError(getErrorMessage(e))
                        }
                    }}
                >
                    {t("save")}
                </Button>
            </Form>
        </>
    )
}
