/** the element of a captcha, which only knows its own functions once its code is loaded */
export type CaptchaWidget = HTMLElement &
    Partial<Pick<AltchaWidgetMethods, "getState" | "verify">>
