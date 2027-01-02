import natsort from "natsort"
import pickRandom from "pick-random"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import Col from "react-bootstrap/Col"
import Form from "react-bootstrap/Form"
import Modal from "react-bootstrap/Modal"
import Row from "react-bootstrap/Row"
import Spinner from "react-bootstrap/Spinner"
import ToggleButton from "react-bootstrap/ToggleButton"
import ToggleButtonGroup from "react-bootstrap/ToggleButtonGroup"
import { useTranslation } from "react-i18next"
import slugify from "slugify"
import { useContext } from "../../context"
import type { Game, Pack } from "../../entities"
import {
    GameSettings as GameSettingsEntity,
    GameState,
    HitSelection,
} from "../../entities"
import GameService from "../../services/games.service"
import HitService from "../../services/hits.service"

/** the whole number a field holds, if it holds one within its range */
function parseSetting(value: string, min: number, max: number): number | null {
    const number = Number(value)

    return value.trim() !== "" &&
        Number.isInteger(number) &&
        number >= min &&
        number <= max
        ? number
        : null
}

/**
 * A field for a whole number within a range. While typing it may hold anything. What it
 * holds is never corrected or dropped without a word: the field says what is wrong with it,
 * once it was left or once saving was tried.
 */
function NumberSetting({
    id,
    label,
    help,
    value,
    min,
    max,
    disabled,
    complain,
    onChange,
}: {
    id: string
    label: string
    help: string
    value: string
    min: number
    max: number
    disabled: boolean
    complain: boolean
    onChange: (value: string) => void
}) {
    const { t } = useTranslation()
    const [left, setLeft] = useState(false)
    const invalid =
        !disabled &&
        (left || complain) &&
        parseSetting(value, min, max) === null

    return (
        <>
            <p id={`${id}-help`}>{help}</p>
            <Form.Group className="mb-2" controlId={id}>
                <Form.Label>{label}</Form.Label>
                <Form.Control
                    type="number"
                    inputMode="numeric"
                    min={min}
                    max={max}
                    disabled={disabled}
                    value={value}
                    isInvalid={invalid}
                    aria-invalid={invalid}
                    aria-describedby={
                        invalid ? `${id}-help ${id}-error` : `${id}-help`
                    }
                    onChange={(e) => onChange(e.currentTarget.value)}
                    onBlur={() => setLeft(true)}
                />
                {invalid ? (
                    <Form.Control.Feedback type="invalid" id={`${id}-error`}>
                        {t("numberOutOfRange", { min, max })}
                    </Form.Control.Feedback>
                ) : null}
            </Form.Group>
        </>
    )
}

const NUMBER_SETTINGS = {
    goal: { id: "game-settings-goal", min: 1, max: 255 },
    startTokens: { id: "game-settings-start-tokens", min: 0, max: 255 },
    hitDuration: { id: "game-settings-hit-duration", min: 1, max: 255 },
} as const

export default function GameSettings({
    game,
    editable,
    show,
    onHide,
}: {
    game: Game
    editable: boolean
    show: boolean
    onHide: () => void
}) {
    const sorter = useMemo(() => natsort(), [])
    const { t } = useTranslation()
    const title = useId()
    const [goal, setGoal] = useState("")
    const [startTokens, setStartTokens] = useState("")
    const [hitDuration, setHitDuration] = useState("")
    // whether saving was tried with a number that is none, which makes its field say so
    const [complain, setComplain] = useState(false)
    const [hitSelection, setHitSelection] = useState<HitSelection>(
        HitSelection.Random,
    )
    const [availablePacks, setAvailablePacks] = useState<Pack[]>([])
    const [packs, setPacks] = useState<string[]>([])
    const selectAllPacks = useRef<HTMLInputElement | null>(null)
    const { showError } = useContext()
    const [randomPacks, setRandomPacks] = useState(5)

    useEffect(() => {
        if (!show) {
            setGoal(game.goal.toString())
            setStartTokens(game.start_tokens.toString())
            setHitDuration(game.hit_duration.toString())
            setComplain(false)
            setPacks(game.packs)
            setHitSelection(game.hit_selection)
        }
    }, [game, show])

    useEffect(() => {
        if (show) {
            ;(async () => {
                const hs = new HitService()
                const availablePacks = await hs.getAllPacks()
                setAvailablePacks(availablePacks)
                if (packs.length === 0)
                    setPacks(availablePacks.map((p) => p.id))
            })()
        } else {
            setAvailablePacks([])
        }
        // don't do this at home kids
        // we're waiting for useEffectEvent to become stable
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [setAvailablePacks, setPacks, show])

    useEffect(() => {
        if (selectAllPacks.current === null) return
        if (
            packs.length > 0 &&
            packs.length !== Object.keys(availablePacks).length
        ) {
            selectAllPacks.current.checked = false
            selectAllPacks.current.indeterminate = true
        } else if (packs.length === 0) {
            selectAllPacks.current.checked = false
            selectAllPacks.current.indeterminate = false
        } else if (packs.length === Object.keys(availablePacks).length) {
            selectAllPacks.current.checked = true
            selectAllPacks.current.indeterminate = false
        }
    }, [packs, availablePacks])

    return (
        <Modal aria-labelledby={title} show={show} onHide={onHide}>
            <Modal.Header closeButton closeLabel={t("cancel")}>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("gameSettings")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {show ? (
                    Object.keys(availablePacks).length === 0 ? (
                        <Spinner animation="border" role="status">
                            <span className="visually-hidden">
                                {t("loading")}
                            </span>
                        </Spinner>
                    ) : (
                        <>
                            <Row>
                                <Col>
                                    <Form>
                                        <NumberSetting
                                            {...NUMBER_SETTINGS.goal}
                                            label={t("goal")}
                                            help={t("gameSettingsHitGoal")}
                                            value={goal}
                                            disabled={!editable}
                                            complain={complain}
                                            onChange={setGoal}
                                        />
                                        <NumberSetting
                                            {...NUMBER_SETTINGS.startTokens}
                                            label={t("startTokens")}
                                            help={t("gameSettingsStartTokens")}
                                            value={startTokens}
                                            disabled={!editable}
                                            complain={complain}
                                            onChange={setStartTokens}
                                        />
                                        <NumberSetting
                                            {...NUMBER_SETTINGS.hitDuration}
                                            label={t("hitDuration")}
                                            help={t("gameSettingsHitDuration")}
                                            value={hitDuration}
                                            disabled={!editable}
                                            complain={complain}
                                            onChange={setHitDuration}
                                        />
                                        <p id="game-settings-hit-selection-help">
                                            {t("gameSettingsHitSelection")}
                                        </p>
                                        <fieldset
                                            className="mb-2"
                                            aria-describedby="game-settings-hit-selection-help"
                                        >
                                            <legend className="form-label fs-6">
                                                {t("hitSelection")}
                                            </legend>
                                            {(
                                                [
                                                    HitSelection.Random,
                                                    HitSelection.Rare,
                                                    HitSelection.Hard,
                                                    HitSelection.Easy,
                                                ] as const
                                            ).map((mode) => (
                                                <Form.Check
                                                    key={`hit-selection-${mode}`}
                                                    type="radio"
                                                    name="hit-selection"
                                                    id={`hit-selection-${mode}`}
                                                    label={t(
                                                        `hitSelection_${mode}`,
                                                    )}
                                                    checked={
                                                        hitSelection === mode
                                                    }
                                                    disabled={!editable}
                                                    onChange={() =>
                                                        setHitSelection(mode)
                                                    }
                                                />
                                            ))}
                                        </fieldset>
                                    </Form>
                                    <hr />
                                </Col>
                            </Row>
                            <Row>
                                <Col>
                                    <h3 className="h4">
                                        {t("pack", { count: 2 })}
                                    </h3>
                                    <p>{t("gameSettingsPacks")}</p>
                                </Col>
                            </Row>
                            <Row>
                                <Col>
                                    <Form.Group className="mb-2">
                                        <Form.Label htmlFor="checkbox-select-all-packs">
                                            {t("selectAll")}
                                        </Form.Label>
                                        <Form.Check
                                            ref={selectAllPacks}
                                            id="checkbox-select-all-packs"
                                            type="checkbox"
                                            placeholder={t("selectAll")}
                                            disabled={!editable}
                                            onChange={(e) => {
                                                if (e.currentTarget.checked)
                                                    setPacks(
                                                        availablePacks.map(
                                                            (p) => p.id,
                                                        ),
                                                    )
                                                else setPacks([])
                                            }}
                                        />
                                    </Form.Group>
                                    <Form.Group className="mb-2">
                                        <Form.Label>
                                            {t("randomPacksLabel")}
                                        </Form.Label>
                                        <Form.Control
                                            className="mb-2"
                                            type="number"
                                            min={1}
                                            max={availablePacks.length}
                                            placeholder={t("randomPacksLabel")}
                                            value={randomPacks}
                                            disabled={!editable}
                                            onChange={(e) =>
                                                setRandomPacks(
                                                    e.currentTarget.value === ""
                                                        ? 0
                                                        : parseInt(
                                                              e.currentTarget
                                                                  .value,
                                                              10,
                                                          ),
                                                )
                                            }
                                        />
                                        <Button
                                            disabled={!editable}
                                            onClick={() =>
                                                setPacks(
                                                    pickRandom(availablePacks, {
                                                        count: randomPacks,
                                                    }).map((p) => p.id),
                                                )
                                            }
                                        >
                                            {t("select")}
                                        </Button>
                                    </Form.Group>
                                    <hr />
                                    <ToggleButtonGroup
                                        vertical
                                        type="checkbox"
                                        value={packs}
                                        onChange={(e) => setPacks(e)}
                                    >
                                        {availablePacks
                                            .toSorted((a, b) =>
                                                sorter(a.name, b.name),
                                            )
                                            .map((p) => (
                                                <ToggleButton
                                                    className="me-2 mb-2"
                                                    value={p.id}
                                                    id={`pack-${slugify(p.name)}`}
                                                    key={`pack-${slugify(p.name)}`}
                                                    disabled={!editable}
                                                >
                                                    {`${p.name} (${p.hits} ${t("hit", { count: 2 })})`}
                                                </ToggleButton>
                                            ))}
                                    </ToggleButtonGroup>
                                </Col>
                            </Row>
                            <Row>
                                <Col>
                                    <Button
                                        disabled={!editable}
                                        onClick={async () => {
                                            const numbers = {
                                                goal: parseSetting(
                                                    goal,
                                                    NUMBER_SETTINGS.goal.min,
                                                    NUMBER_SETTINGS.goal.max,
                                                ),
                                                startTokens: parseSetting(
                                                    startTokens,
                                                    NUMBER_SETTINGS.startTokens
                                                        .min,
                                                    NUMBER_SETTINGS.startTokens
                                                        .max,
                                                ),
                                                hitDuration: parseSetting(
                                                    hitDuration,
                                                    NUMBER_SETTINGS.hitDuration
                                                        .min,
                                                    NUMBER_SETTINGS.hitDuration
                                                        .max,
                                                ),
                                            }
                                            const wrong = (
                                                [
                                                    "goal",
                                                    "startTokens",
                                                    "hitDuration",
                                                ] as const
                                            ).find(
                                                (name) =>
                                                    numbers[name] === null,
                                            )

                                            // nothing is saved while a number is none. The first field
                                            // that is wrong gets the focus, it says what it needs
                                            if (wrong !== undefined) {
                                                setComplain(true)
                                                document
                                                    .getElementById(
                                                        NUMBER_SETTINGS[wrong]
                                                            .id,
                                                    )
                                                    ?.focus()
                                                return
                                            }

                                            const gs = new GameService()
                                            try {
                                                await gs.update(
                                                    game.id,
                                                    GameSettingsEntity.parse({
                                                        goal: numbers.goal,
                                                        hit_duration:
                                                            numbers.hitDuration,
                                                        start_tokens:
                                                            numbers.startTokens,
                                                        packs: packs,
                                                        hit_selection:
                                                            hitSelection,
                                                    }),
                                                )
                                                onHide()
                                            } catch (e) {
                                                showError(
                                                    (
                                                        e as {
                                                            message: string
                                                            status: number
                                                        }
                                                    ).message,
                                                )
                                            }
                                        }}
                                    >
                                        {game.state !== GameState.Open
                                            ? t("gameAlreadyRunning")
                                            : !editable
                                              ? t("gameSettingsNotCreator")
                                              : t("save")}
                                    </Button>
                                </Col>
                            </Row>
                        </>
                    )
                ) : (
                    ""
                )}
            </Modal.Body>
        </Modal>
    )
}
