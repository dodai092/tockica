// Source: docs/copy/source.md, homepage section 8. English is verbatim from Dunia's doc,
// typos and curly apostrophes included. Croatian is Antun's translation in the informal "ti"
// form (Dunia chose "ti"), Dunia approves before launch. A null renders a Placeholder, never
// the other language. Paragraphs in an answer are separated by "\n".
export type FaqItem = {
  q: { hr: string | null; en: string };
  a: { hr: string | null; en: string | null };
};

export const faq: FaqItem[] = [
  {
    q: { hr: 'Koji su događaji prikladni za početnike?', en: 'Which classes are beginner friendly?' },
    a: {
      hr: 'Svi. Naši instruktori će ti pomoći da pronađeš ritam i voziš svojim tempom. Dobrodošle su sve razine kondicije, a uvijek možeš sjesti, ustati, usporiti ili uzeti predah kad god ti zatreba, bez obzira na događaj ili instruktora. Ovo je tvojih 50 minuta.\nAko želiš krenuti nešto sporijim tempom, preporučujemo ABS Spin događaje s Ivanom. ABS Spin se više usredotočuje na snagu i kontrolirane pokrete nego na brze sprinteve i tempo.',
      en: 'All of them. Our instructors will help you find the beat and ride at your own pace. We welcome all fitness levels, and you’re always free to sit, stand, slow down or take a break whenever you need to, regardless of the class or instructor. These are your 50 minutes.\nIf you’d prefer to start with a slightly slower tempo, we recommend Ivana’s ABS spin classes. ABS Spin class focuses a more on strength and controlled movement, rather than quick sprints and pace.',
    },
  },
  {
    q: { hr: 'Što trebam ponijeti?', en: 'What do i need to bring?' },
    a: {
      hr: 'Čistu obuću, vodu i ručnik. Po potrebi na recepciji slobodno zatraži svjež ručnik, a vodu uvijek možeš kupiti u studiju.',
      en: 'Clean shoes, water and towel. If needed, feel free to ask for a fresh towel at reception, and you can always buy water at the studio.',
    },
  },
  {
    q: { hr: 'Koliko ranije trebam doći?', en: 'How early should I arrive?' },
    a: {
      hr: 'Ako dolaziš prvi put, dođi 15 minuta ranije kako bi imao dovoljno vremena namjestiti bicikl, upoznati se s konceptom događaja i prostorom prije početka.',
      en: 'If you are new, arrive 15 minutes early so you have enough time to set up your bike, get familiar with the workout concept, and settle into the studio before class starts.',
    },
  },
  {
    q: { hr: 'Što ako moram otkazati?', en: 'What if I need to cancel?' },
    a: {
      // The second paragraph is not Dunia's wording: Antun relayed the rule and approved it on 2026-11-17.
      hr: 'Otkazivanje je moguće najkasnije 6 sati prije početka događaja.\nAko otkažeš kasnije, događaj se ne vraća.',
      en: 'Cancellation window is 6 hours prior to the lesson.\nIf you cancel later, the class is not refunded.',
    },
  },
  // Dunia's own text in both languages (2026-11-17), reproduced exactly, "kredite" included. In the Croatian, "trening"
  // is now "događaj" (her note of 2026-11-30).
  {
    q: {
      hr: 'Što ako mi nakon 10.12. ostanu neiskorišteni događaji?',
      en: 'What if I still have unused classes after 10 December?',
    },
    a: {
      hr: 'Ako ti nakon 10.12. ostane koji neiskorišteni događaj, preostali kredite će se prenijeti na tvoj profil i moći ćeš ih iskoristiti na spin događajima nakon ponovnog otvaranja Točkice.',
      en: 'If you have any unused classes remaining after 10 December, they will be transferred to your account so you can use them for spin classes once the studio reopens in 2027.',
    },
  },
];
