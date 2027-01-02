import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import deepcopy from "deep-copy"
import natsort from "natsort"
import {
    type FocusEvent,
    type FormEvent,
    useEffect,
    useId,
    useMemo,
    useState,
} from "react"
import Button from "react-bootstrap/Button"
import Form from "react-bootstrap/Form"
import Modal from "react-bootstrap/Modal"
import Table from "react-bootstrap/Table"
import { useTranslation } from "react-i18next"
import { Link, useLoaderData, useNavigate } from "react-router"
import YouTube from "react-youtube"
import { useImmer } from "use-immer"
import { useContext } from "../context"
import { FullHit, HitIssueType, HitStats, Pack } from "../entities"
import { Events, IssueCreatedData, IssueDeletedData } from "../events"
import FA from "../focus-anchor"
import { useRevalidate } from "../hooks"
import ReportHitIssueModal from "../modals/report-hit-issue"
import NumberInput from "../number-input"
import HitService from "../services/hits.service"
import { getErrorMessage, RE_YOUTUBE } from "../utils"
import { HitPlayer } from "./game/hit-player"

function DeleteHitModal({
    show,
    onHide,
}: {
    show: boolean
    onHide: (yes: boolean) => void
}) {
    const { t } = useTranslation()
    const title = useId()
    const question = useId()

    useEffect(() => {
        if (show) EventManager.publish(Events.popup)
    }, [show])

    return (
        <Modal
            aria-labelledby={title}
            aria-describedby={question}
            show={show}
            onHide={() => {}}
        >
            <Modal.Header>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("deleteHit")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {show ? (
                    <>
                        <p className="h2" id={question}>
                            {t("deleteHitQuestion")}
                        </p>
                        <Button onClick={() => onHide(false)}>{t("no")}</Button>
                        <Button onClick={() => onHide(true)}>{t("yes")}</Button>
                    </>
                ) : (
                    ""
                )}
            </Modal.Body>
        </Modal>
    )
}

function DeleteIssueModal({
    show,
    onHide,
}: {
    show: boolean
    onHide: (yes: boolean) => void
}) {
    const { t } = useTranslation()
    const title = useId()
    const question = useId()

    useEffect(() => {
        if (show) EventManager.publish(Events.popup)
    }, [show])

    return (
        <Modal
            aria-labelledby={title}
            aria-describedby={question}
            show={show}
            onHide={() => {}}
        >
            <Modal.Header>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("deleteIssue")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {show ? (
                    <>
                        <p className="h2" id={question}>
                            {t("deleteIssueQuestion")}
                        </p>
                        <Button onClick={() => onHide(false)}>{t("no")}</Button>
                        <Button onClick={() => onHide(true)}>{t("yes")}</Button>
                    </>
                ) : (
                    ""
                )}
            </Modal.Body>
        </Modal>
    )
}

export default function Hit() {
    const hitService = useMemo(() => new HitService(), [])
    const sorter = useMemo(() => natsort(), [])
    const { t } = useTranslation()
    const [hit, availablePacks, stats] = useLoaderData() as [
        FullHit,
        Pack[],
        HitStats,
    ]
    const { user, showError } = useContext()
    const [editing, setEditing] = useState(false)
    const [editingHit, setEditingHit] = useImmer<FullHit>({
        title: "",
        artist: "",
        year: 0,
        belongs_to: "",
        playback_offset: 0,
        yt_id: "",
        packs: [],
        id: "",
    } satisfies FullHit)
    const [youtubeUrl, setYoutubeUrl] = useState("")
    const isUrlValid = RE_YOUTUBE.test(youtubeUrl)
    const [leftUrl, setLeftUrl] = useState(false)
    const [leftYear, setLeftYear] = useState(false)
    // An empty field is one that still has to be filled in, which it says itself. Wrong
    // is only what somebody entered, and only once they are done entering it.
    const urlWrong = leftUrl && youtubeUrl !== "" && !isUrlValid
    // what the browser cannot read as a number stays in the field, but arrives here as 0
    const [yearUnreadable, setYearUnreadable] = useState(false)
    const yearWrong = leftYear && (editingHit.year < 0 || yearUnreadable)
    const [showDeleteHitModal, setShowDeleteHitModal] = useState(false)
    const [showReportIssueModal, setShowReportIssueModal] = useState(false)
    const [issueToDelete, setIssueToDelete] = useState<string | undefined>()
    const reload = useRevalidate()
    const navigate = useNavigate()
    const canDeleteIssues = useMemo(
        () => user?.permissions.delete_issues === true,
        [user],
    )
    const canReadIssues = useMemo(
        () => user?.permissions.read_issues === true,
        [user],
    )

    useEffect(() => {
        if (!canReadIssues || !hit.id) return

        const unsubscribeIssueCreated = EventManager.subscribe(
            Events.issueCreated,
            (e: IssueCreatedData) => {
                if (e.issue.hit_id === hit.id) reload()
            },
        )
        const unsubscribeIssueDeleted = EventManager.subscribe(
            Events.issueDeleted,
            (e: IssueDeletedData) => {
                if (e.hitId === hit.id) reload()
            },
        )

        return () => {
            unsubscribeIssueCreated()
            unsubscribeIssueDeleted()
        }
    }, [canReadIssues, hit.id, reload])

    return (
        <>
            <Helmet>
                <title>{`${hit.artist}: ${hit.title} - Hitster`}</title>
            </Helmet>
            <FA>
                <h2>{`${hit.artist}: ${hit.title}`}</h2>
            </FA>
            {!editing && user?.permissions.write_hits ? (
                <>
                    <Button
                        onClick={() => {
                            const url = `https://www.youtube.com/watch?v=${hit.yt_id}`
                            // A stored ID might be more than an ID. What gets saved has to
                            // be what the address below stands for, like after typing it.
                            const match = RE_YOUTUBE.exec(url)

                            setEditingHit({
                                ...deepcopy(hit),
                                yt_id: match !== null ? match[1] : hit.yt_id,
                            })
                            setYoutubeUrl(url)
                            // a stored address is an entry that is finished, so a wrong one
                            // says so at once and not only after the field was visited
                            setLeftUrl(match === null)
                            setLeftYear(false)
                            setYearUnreadable(false)
                            setEditing(true)
                        }}
                    >
                        {t("edit")}
                    </Button>
                    <Button onClick={() => setShowDeleteHitModal(true)}>
                        {t("delete")}
                    </Button>
                    <DeleteHitModal
                        show={showDeleteHitModal}
                        onHide={(yes) => {
                            setShowDeleteHitModal(false)
                            if (yes) {
                                ;(async () => {
                                    try {
                                        await hitService.deleteHit(hit.id!)
                                        navigate(-1)
                                    } catch (e) {
                                        showError(getErrorMessage(e))
                                    }
                                })()
                            }
                        }}
                    />
                </>
            ) : editing ? (
                <Button
                    onClick={() => {
                        setEditing(false)
                        setEditingHit((h) => {
                            h.title = ""
                            h.artist = ""
                            h.year = 0
                            h.playback_offset = 0
                            h.id = ""
                            h.yt_id = ""
                            h.packs = []
                            h.belongs_to = ""
                        })
                        setYoutubeUrl("")
                    }}
                >
                    {t("cancel")}
                </Button>
            ) : (
                ""
            )}
            {user?.permissions.write_issues ? (
                <>
                    <Button
                        className={user?.permissions.write_hits ? "ms-2" : ""}
                        onClick={() => setShowReportIssueModal(true)}
                    >
                        {t("reportIssue")}
                    </Button>
                    <ReportHitIssueModal
                        show={showReportIssueModal}
                        hitId={hit.id ?? ""}
                        onHide={() => setShowReportIssueModal(false)}
                    />
                </>
            ) : (
                ""
            )}
            <DeleteIssueModal
                show={issueToDelete !== undefined}
                onHide={(yes) => {
                    const issueId = issueToDelete
                    if (yes && issueId) {
                        ;(async () => {
                            try {
                                if (!hit.id) {
                                    showError(t("error"))
                                    setIssueToDelete(undefined)
                                    return
                                }
                                await hitService.deleteIssue(hit.id, issueId)
                                reload()
                            } catch (e) {
                                showError(getErrorMessage(e))
                            }
                            setIssueToDelete(undefined)
                        })()
                    } else {
                        setIssueToDelete(undefined)
                    }
                }}
            />
            <Form onSubmit={(e) => e.preventDefault()}>
                <Form.Group className="mb-2" controlId="hit-title">
                    {editing ? (
                        <>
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
                        </>
                    ) : (
                        <Form.Text muted>
                            {t("title") + ": " + hit.title}
                        </Form.Text>
                    )}
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-artist">
                    {editing ? (
                        <>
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
                        </>
                    ) : (
                        <Form.Text muted>
                            {t("artist") + ": " + hit.artist}
                        </Form.Text>
                    )}
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-year">
                    {editing ? (
                        <>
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
                                    setYearUnreadable(
                                        e.currentTarget.validity.badInput,
                                    )
                                }
                                // A browser may clear what it cannot read when the field is left. That is no
                                // input, so ask again.
                                onBlur={(e: FocusEvent<HTMLInputElement>) => {
                                    setYearUnreadable(
                                        e.currentTarget.validity.badInput,
                                    )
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
                        </>
                    ) : (
                        <Form.Text muted>
                            {t("year") + ": " + hit.year}
                        </Form.Text>
                    )}
                </Form.Group>
                <Form.Group className="mb-2" controlId="hit-belongs-to">
                    {editing ? (
                        <>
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
                        </>
                    ) : (
                        <Form.Text muted>
                            {t("belongsTo") +
                                ": " +
                                (hit.belongs_to ? hit.belongs_to : "---")}
                        </Form.Text>
                    )}
                </Form.Group>
                {editing ? (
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
                                                            h.packs.indexOf(
                                                                p.id,
                                                            ),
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
                ) : (
                    <Form.Group className="mb-2">
                        <Form.Text muted>{t("pack", { count: 2 })}</Form.Text>
                        <ul>
                            {availablePacks
                                // skips packs which are not part of the loaded list
                                .filter((p) => hit.packs.includes(p.id))
                                .toSorted((a, b) => sorter(a.name, b.name))
                                .map((p) => (
                                    <li key={`pack-${p.id}`}>
                                        <Link
                                            to={`/hits/?packs=${p.id}`}
                                        >{`${p.name}`}</Link>
                                    </li>
                                ))}
                        </ul>
                    </Form.Group>
                )}
                {editing ? (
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
                ) : (
                    <YouTube
                        videoId={hit.yt_id}
                        opts={{
                            playerVars: {
                                start: hit.playback_offset,
                                autoplay: 0,
                            },
                        }}
                    />
                )}
                {editing ? (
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
                ) : (
                    ""
                )}
                {editing ? (
                    <div className="mb-2">
                        <HitPlayer
                            src={
                                hit.downloaded
                                    ? `/api/hits/${hit.id}/audio`
                                    : ""
                            }
                            duration={0}
                            autoplay={false}
                        />
                    </div>
                ) : (
                    ""
                )}
                {editing ? (
                    <Button
                        // a hit without a year cannot be sorted in
                        disabled={!isUrlValid || editingHit.year < 1}
                        onClick={async () => {
                            try {
                                await hitService.updateHit(editingHit)
                                setEditing(false)
                                setEditingHit({
                                    title: "",
                                    artist: "",
                                    year: 0,
                                    belongs_to: "",
                                    playback_offset: 0,
                                    yt_id: "",
                                    packs: [],
                                    id: "",
                                } satisfies FullHit)
                                reload()
                            } catch (e) {
                                showError(getErrorMessage(e))
                            }
                        }}
                    >
                        {t("save")}
                    </Button>
                ) : (
                    ""
                )}
            </Form>
            {!editing ? (
                <>
                    <h3>{t("statsHeading")}</h3>
                    <Table responsive>
                        <tbody>
                            <tr>
                                <td>{t("statsReveals")}</td>
                                <td>{stats.reveals}</td>
                            </tr>
                            <tr>
                                <td>{t("statsCorrectGuesses")}</td>
                                <td>{stats.correct_guesses}</td>
                            </tr>
                            <tr>
                                <td>{t("statsGuessRate")}</td>
                                <td>
                                    {stats.reveals > 0
                                        ? `${Math.round(
                                              (stats.correct_guesses /
                                                  stats.reveals) *
                                                  100,
                                          )}%`
                                        : "-"}
                                </td>
                            </tr>
                            <tr>
                                <td>{t("statsSkips")}</td>
                                <td>{stats.skips}</td>
                            </tr>
                            <tr>
                                <td>{t("statsTokensEarned")}</td>
                                <td>{stats.tokens_earned}</td>
                            </tr>
                        </tbody>
                    </Table>
                </>
            ) : (
                ""
            )}
            {canReadIssues && !editing ? (
                <>
                    <h3>
                        {t("issuesHeading", {
                            count: hit.issues ? hit.issues.length : 0,
                        })}
                    </h3>
                    <Table responsive>
                        <thead>
                            <tr>
                                <th scope="col">{t("type")}</th>
                                <th scope="col">{t("message")}</th>
                                <th scope="col">{t("createdAt")}</th>
                                <th scope="col">{t("lastModified")}</th>
                                {canDeleteIssues ? (
                                    <th scope="col">{t("action")}</th>
                                ) : null}
                            </tr>
                        </thead>
                        <tbody>
                            {hit.issues && hit.issues.length > 0 ? (
                                hit.issues.map((issue) => (
                                    <tr key={issue.id}>
                                        <td>
                                            {issue.type === HitIssueType.Auto
                                                ? t("automatic")
                                                : t("custom")}
                                        </td>
                                        <td>{issue.message}</td>
                                        <td>
                                            {issue.created_at.toLocaleString()}
                                        </td>
                                        <td>
                                            {issue.last_modified.toLocaleString()}
                                        </td>
                                        {canDeleteIssues ? (
                                            <td>
                                                <Button
                                                    onClick={() =>
                                                        setIssueToDelete(
                                                            issue.id,
                                                        )
                                                    }
                                                >
                                                    {t("delete")}
                                                </Button>
                                            </td>
                                        ) : null}
                                    </tr>
                                ))
                            ) : (
                                <tr>
                                    <td colSpan={canDeleteIssues ? 5 : 4}>
                                        {t("noIssues")}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </Table>
                </>
            ) : (
                ""
            )}
        </>
    )
}
