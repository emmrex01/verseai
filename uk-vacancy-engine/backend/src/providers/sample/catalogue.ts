import type { DepartmentSlug } from "../../domain/departments.js";
import type { RegionSlug } from "../../domain/regions.js";
import type { EmploymentType, SalaryPeriod, WorkArrangement } from "../../domain/types.js";

/**
 * Templates for FICTIONAL sample vacancies. Employer names are invented and carry
 * "(Sample)" so they cannot be mistaken for real organisations.
 */
export interface RoleTemplate {
  title: string;
  skills: string[];
  /** Salary band in GBP for the given period. */
  salary: [number, number];
  period: SalaryPeriod;
  types: EmploymentType[];
  arrangements: WorkArrangement[];
}

export interface DepartmentCatalogue {
  employers: string[];
  roles: RoleTemplate[];
}

const FT: EmploymentType[] = ["full_time"];
const FT_PT: EmploymentType[] = ["full_time", "part_time"];
const ONSITE: WorkArrangement[] = ["on_site"];
const ANY: WorkArrangement[] = ["on_site", "hybrid", "remote"];
const OFFICE: WorkArrangement[] = ["on_site", "hybrid"];

export const CATALOGUE: Record<DepartmentSlug, DepartmentCatalogue> = {
  "technology-it": {
    employers: ["Brightbyte Software (Sample)", "Northgate Cloud Systems (Sample)", "Kestrel Data Labs (Sample)", "Pennine Digital (Sample)"],
    roles: [
      { title: "Senior Software Engineer", skills: ["TypeScript", "Node.js", "PostgreSQL", "AWS"], salary: [60000, 85000], period: "year", types: FT, arrangements: ANY },
      { title: "Frontend Developer", skills: ["React", "TypeScript", "CSS", "Accessibility"], salary: [40000, 60000], period: "year", types: FT, arrangements: ANY },
      { title: "Data Engineer", skills: ["Python", "SQL", "Airflow", "dbt"], salary: [50000, 70000], period: "year", types: FT, arrangements: OFFICE },
      { title: "IT Support Technician", skills: ["Windows", "Microsoft 365", "Networking", "Customer Service"], salary: [24000, 30000], period: "year", types: FT, arrangements: ONSITE },
      { title: "DevOps Engineer", skills: ["Kubernetes", "Terraform", "CI/CD", "Linux"], salary: [450, 600], period: "day", types: ["contract"], arrangements: ANY },
      { title: "Cyber Security Analyst", skills: ["SIEM", "Incident Response", "Networking", "ISO 27001"], salary: [45000, 65000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Junior Software Developer Apprentice", skills: ["JavaScript", "Git", "HTML"], salary: [20000, 23000], period: "year", types: ["apprenticeship"], arrangements: ONSITE },
    ],
  },
  healthcare: {
    employers: ["Riverside Community Health Trust (Sample)", "Oakwell Care Homes (Sample)", "Harbour Medical Practice (Sample)", "Meadowview Clinics (Sample)"],
    roles: [
      { title: "Registered Nurse", skills: ["NMC Registration", "Patient Care", "Medication Administration"], salary: [28407, 34581], period: "year", types: FT_PT, arrangements: ONSITE },
      { title: "Healthcare Assistant", skills: ["Personal Care", "Observations", "Teamwork"], salary: [11.5, 13], period: "hour", types: ["full_time", "part_time", "temporary"], arrangements: ONSITE },
      { title: "Physiotherapist", skills: ["HCPC Registration", "Rehabilitation", "Musculoskeletal"], salary: [35392, 42618], period: "year", types: FT, arrangements: ONSITE },
      { title: "Pharmacy Technician", skills: ["GPhC Registration", "Dispensing", "Stock Control"], salary: [27000, 32000], period: "year", types: FT_PT, arrangements: ONSITE },
      { title: "Clinical Coder", skills: ["ICD-10", "OPCS-4", "Attention to Detail"], salary: [26000, 31000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Senior Care Worker", skills: ["Care Planning", "Safeguarding", "Leadership"], salary: [12.5, 14.5], period: "hour", types: FT_PT, arrangements: ONSITE },
    ],
  },
  education: {
    employers: ["Hillcrest Academy Trust (Sample)", "Ashford Primary School (Sample)", "Northern Lights College (Sample)", "Elmstead Learning Centre (Sample)"],
    roles: [
      { title: "Secondary Maths Teacher", skills: ["QTS", "Lesson Planning", "GCSE Mathematics"], salary: [31650, 43607], period: "year", types: FT, arrangements: ONSITE },
      { title: "Primary Teacher", skills: ["QTS", "Phonics", "Classroom Management"], salary: [31650, 43607], period: "year", types: FT_PT, arrangements: ONSITE },
      { title: "Teaching Assistant", skills: ["SEN Support", "Safeguarding", "Literacy"], salary: [19000, 23000], period: "year", types: ["part_time", "temporary"], arrangements: ONSITE },
      { title: "SENCO", skills: ["SEN Code of Practice", "EHCP", "Leadership"], salary: [40000, 50000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Further Education Lecturer in Engineering", skills: ["Teaching Qualification", "Engineering", "Assessment"], salary: [32000, 40000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Exams Officer", skills: ["Exam Administration", "Organisation", "Microsoft Excel"], salary: [24000, 28000], period: "year", types: FT, arrangements: ONSITE },
    ],
  },
  "finance-accounting": {
    employers: ["Thistle & Grant Accountants (Sample)", "Crownpoint Financial Services (Sample)", "Ledgerline Partners (Sample)", "Marlow Bank (Sample)"],
    roles: [
      { title: "Management Accountant", skills: ["ACCA", "Budgeting", "Microsoft Excel", "Variance Analysis"], salary: [42000, 52000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Accounts Payable Clerk", skills: ["Purchase Ledger", "Sage", "Reconciliation"], salary: [24000, 27000], period: "year", types: FT_PT, arrangements: OFFICE },
      { title: "Financial Analyst", skills: ["Financial Modelling", "Forecasting", "SQL", "Power BI"], salary: [45000, 60000], period: "year", types: FT, arrangements: ANY },
      { title: "Payroll Administrator", skills: ["Payroll", "HMRC RTI", "Pensions"], salary: [26000, 30000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Audit Senior", skills: ["ACA", "External Audit", "IFRS"], salary: [45000, 55000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Interim Finance Manager", skills: ["CIMA", "Month-End Close", "Leadership"], salary: [400, 550], period: "day", types: ["contract"], arrangements: OFFICE },
    ],
  },
  "engineering-manufacturing": {
    employers: ["Severn Precision Engineering (Sample)", "Clydeside Fabrication (Sample)", "Midland Motion Systems (Sample)", "Teesworks Components (Sample)"],
    roles: [
      { title: "Mechanical Design Engineer", skills: ["SolidWorks", "GD&T", "FEA"], salary: [38000, 50000], period: "year", types: FT, arrangements: OFFICE },
      { title: "CNC Machinist", skills: ["CNC Milling", "Fanuc", "Technical Drawings"], salary: [15, 19], period: "hour", types: FT, arrangements: ONSITE },
      { title: "Maintenance Engineer", skills: ["Electrical Maintenance", "PLC", "Fault Finding"], salary: [38000, 46000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Quality Inspector", skills: ["ISO 9001", "CMM", "Root Cause Analysis"], salary: [27000, 32000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Production Operative", skills: ["Manual Handling", "Health and Safety", "Teamwork"], salary: [11.44, 12.5], period: "hour", types: ["full_time", "temporary"], arrangements: ONSITE },
      { title: "Electrical Engineer", skills: ["AutoCAD Electrical", "18th Edition", "Control Systems"], salary: [42000, 55000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Engineering Apprentice", skills: ["Mechanical Aptitude", "Maths"], salary: [18000, 21000], period: "year", types: ["apprenticeship"], arrangements: ONSITE },
    ],
  },
  "business-administration": {
    employers: ["Calder Business Services (Sample)", "Westbridge Housing Association (Sample)", "Fenwick Legal (Sample)", "Union Square Consulting (Sample)"],
    roles: [
      { title: "Office Administrator", skills: ["Microsoft Office", "Diary Management", "Communication"], salary: [23000, 26000], period: "year", types: FT_PT, arrangements: OFFICE },
      { title: "HR Advisor", skills: ["CIPD", "Employee Relations", "Recruitment"], salary: [30000, 36000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Project Coordinator", skills: ["Project Management", "Stakeholder Management", "Microsoft Project"], salary: [28000, 34000], period: "year", types: FT, arrangements: ANY },
      { title: "Executive Assistant", skills: ["Diary Management", "Minute Taking", "Discretion"], salary: [35000, 42000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Data Entry Clerk", skills: ["Typing", "Accuracy", "Microsoft Excel"], salary: [11.44, 12.5], period: "hour", types: ["temporary", "part_time"], arrangements: ANY },
      { title: "Business Analyst", skills: ["Requirements Gathering", "Process Mapping", "SQL"], salary: [45000, 58000], period: "year", types: FT, arrangements: ANY },
    ],
  },
  "sales-marketing": {
    employers: ["Bluefinch Media (Sample)", "Granite Retail Brands (Sample)", "Signal Growth Agency (Sample)", "Copperleaf Telecom (Sample)"],
    roles: [
      { title: "Digital Marketing Executive", skills: ["SEO", "Google Analytics", "Paid Social", "Content Marketing"], salary: [27000, 33000], period: "year", types: FT, arrangements: ANY },
      { title: "Business Development Manager", skills: ["B2B Sales", "CRM", "Negotiation"], salary: [40000, 55000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Sales Executive", skills: ["Telesales", "Salesforce", "Customer Service"], salary: [24000, 28000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Marketing Manager", skills: ["Brand Strategy", "Budget Management", "Campaign Planning"], salary: [45000, 60000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Content Writer", skills: ["Copywriting", "SEO", "WordPress"], salary: [200, 280], period: "day", types: ["contract"], arrangements: ["remote"] },
      { title: "Account Manager", skills: ["Account Management", "Upselling", "HubSpot"], salary: [30000, 38000], period: "year", types: FT, arrangements: OFFICE },
    ],
  },
  "logistics-transport": {
    employers: ["Roadstar Haulage (Sample)", "Portside Distribution (Sample)", "Swiftlane Couriers (Sample)", "Ironbridge Rail Services (Sample)"],
    roles: [
      { title: "HGV Class 1 Driver", skills: ["C+E Licence", "CPC", "Digital Tachograph"], salary: [16, 19.5], period: "hour", types: ["full_time", "temporary"], arrangements: ONSITE },
      { title: "Warehouse Operative", skills: ["Forklift Licence", "Pick and Pack", "Stock Control"], salary: [11.44, 13], period: "hour", types: ["full_time", "part_time", "temporary"], arrangements: ONSITE },
      { title: "Transport Planner", skills: ["Route Planning", "Microsoft Excel", "Fleet Management"], salary: [30000, 36000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Logistics Manager", skills: ["Supply Chain", "WMS", "Leadership"], salary: [45000, 55000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Multi-drop Delivery Driver", skills: ["Category B Licence", "Customer Service", "Time Management"], salary: [12, 14], period: "hour", types: FT_PT, arrangements: ONSITE },
      { title: "Supply Chain Analyst", skills: ["SQL", "Demand Planning", "SAP"], salary: [35000, 45000], period: "year", types: FT, arrangements: ANY },
    ],
  },
  "construction-trades": {
    employers: ["Keystone Build Group (Sample)", "Redbrick Homes (Sample)", "Archway Civil Engineering (Sample)", "Spark & Pipe Services (Sample)"],
    roles: [
      { title: "Site Manager", skills: ["SMSTS", "CSCS Card", "Health and Safety"], salary: [50000, 62000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Electrician", skills: ["18th Edition", "NVQ Level 3", "Testing and Inspection"], salary: [18, 23], period: "hour", types: ["full_time", "contract"], arrangements: ONSITE },
      { title: "Plumber", skills: ["Gas Safe", "NVQ Level 2", "Heating Systems"], salary: [17, 22], period: "hour", types: FT, arrangements: ONSITE },
      { title: "Quantity Surveyor", skills: ["RICS", "Cost Estimation", "NEC Contracts"], salary: [45000, 58000], period: "year", types: FT, arrangements: OFFICE },
      { title: "Carpenter", skills: ["Second Fix", "CSCS Card", "Power Tools"], salary: [180, 220], period: "day", types: ["contract"], arrangements: ONSITE },
      { title: "Groundworker", skills: ["CSCS Card", "CPCS", "Drainage"], salary: [14, 17], period: "hour", types: ["full_time", "temporary"], arrangements: ONSITE },
    ],
  },
  "hospitality-retail": {
    employers: ["The Copper Kettle Hotels (Sample)", "Greenway Supermarkets (Sample)", "Bramble Street Kitchen (Sample)", "Seaside Leisure Parks (Sample)"],
    roles: [
      { title: "Head Chef", skills: ["Menu Development", "Food Hygiene Level 3", "Kitchen Management"], salary: [35000, 42000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Retail Store Manager", skills: ["Retail Management", "P&L", "Visual Merchandising"], salary: [32000, 40000], period: "year", types: FT, arrangements: ONSITE },
      { title: "Customer Assistant", skills: ["Customer Service", "Cash Handling", "Stock Replenishment"], salary: [11.44, 12.2], period: "hour", types: ["part_time", "temporary"], arrangements: ONSITE },
      { title: "Hotel Receptionist", skills: ["Opera PMS", "Customer Service", "Languages"], salary: [11.5, 12.5], period: "hour", types: FT_PT, arrangements: ONSITE },
      { title: "Bar Supervisor", skills: ["Personal Licence", "Cocktails", "Team Leadership"], salary: [12, 13.5], period: "hour", types: FT_PT, arrangements: ONSITE },
      { title: "E-commerce Merchandiser", skills: ["Shopify", "Google Analytics", "Product Copy"], salary: [27000, 32000], period: "year", types: FT, arrangements: ANY },
    ],
  },
};

export const SAMPLE_LOCATIONS: { city: string; region: RegionSlug }[] = [
  { city: "London", region: "london" },
  { city: "Manchester", region: "north-west" },
  { city: "Liverpool", region: "north-west" },
  { city: "Birmingham", region: "west-midlands" },
  { city: "Coventry", region: "west-midlands" },
  { city: "Leeds", region: "yorkshire-humber" },
  { city: "Sheffield", region: "yorkshire-humber" },
  { city: "Newcastle upon Tyne", region: "north-east" },
  { city: "Bristol", region: "south-west" },
  { city: "Exeter", region: "south-west" },
  { city: "Reading", region: "south-east" },
  { city: "Brighton", region: "south-east" },
  { city: "Cambridge", region: "east-of-england" },
  { city: "Norwich", region: "east-of-england" },
  { city: "Nottingham", region: "east-midlands" },
  { city: "Leicester", region: "east-midlands" },
  { city: "Cardiff", region: "wales" },
  { city: "Swansea", region: "wales" },
  { city: "Glasgow", region: "scotland" },
  { city: "Edinburgh", region: "scotland" },
  { city: "Aberdeen", region: "scotland" },
  { city: "Belfast", region: "northern-ireland" },
];
