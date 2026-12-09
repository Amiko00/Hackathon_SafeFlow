const explicit = /(?<!\p{L})(?:მიყიდე|შემიძინე|შეიძინე|იყიდე|ვიყიდოთ|შევიძინოთ|შემიკვეთე|დამიკვეთე|შეუკვეთე|მინდა[^.!?;]{0,100}(?:ვიყიდო|შევიძინო|შევუკვეთო|ყიდვა|შეძენა|შეკვეთა))(?!\p{L})/u;
const searchOnly = /(?<!\p{L})(?:(?:არ|ნუ|აღარ)\s+(?:მინდა|ვაპირებ|ვიყიდ|იყიდ|მიყიდ|შემიძინ|შეიძინ|შევიძინ|ყიდვ|შე[ვუ]?უკვეთ|შემიკვეთ|დამიკვეთ)|ჯერ\s|(?:მხოლოდ|უბრალოდ)\s+(?:მაჩვენ|მოძებნ|მომიძებნ|შეადარ|ვნახ|ვადარ|ფას|ვეძებ|ძიებ|გადახედ)|(?:ვფიქრობ|თუ გადავწყვეტ|შეიძლება|ალბათ)(?!\p{L}))/u;
const deliveryCity = /^(?:თბილის(?:ი|ში)|ქუთაის(?:ი|ში)|ბათუმ(?:ი|ში)|tbilisi|kutaisi|batumi)(?:[.!?, ]|გთხოვ)*$/iu;

export function requestedPurchase(message: string, awaitingDeliveryCity = false): boolean {
  const text = message.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (searchOnly.test(text)) return false;
  // Quoted examples are excluded from the purchase-intent check.
  const unquoted = text.replace(/„[^“”]*[“”]|"[^"]*"|'[^']*'|«[^»]*»/gu, '');
  return explicit.test(unquoted) || (awaitingDeliveryCity && deliveryCity.test(text));
}
