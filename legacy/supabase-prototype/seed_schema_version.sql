insert into schema_versions(version,schema) values ('1.0', $j${
 "$schema": "https://json-schema.org/draft/2020-12/schema",
 "title": "Ayurveda visit record",
 "description": "One record = one visit. Group visits by patient_id. Baseline sections (background, lifestyle, physiology) are present on first visits only.",
 "type": "object",
 "required": [
  "patient_id",
  "visit_date",
  "visit_type"
 ],
 "properties": {
  "schema_version": {
   "const": "1.0"
  },
  "patient_id": {
   "title": "Patient ID (code only, no name or phone)",
   "type": [
    "string",
    "null"
   ]
  },
  "visit_date": {
   "title": "Visit date",
   "type": "string",
   "format": "date"
  },
  "visit_type": {
   "title": "Visit type",
   "type": [
    "string",
    "null"
   ],
   "enum": [
    "First visit",
    "Follow-up",
    null
   ]
  },
  "age": {
   "title": "Age (years)",
   "type": [
    "number",
    "null"
   ],
   "minimum": 0,
   "maximum": 120
  },
  "sex": {
   "title": "Sex",
   "type": [
    "string",
    "null"
   ],
   "enum": [
    "Female",
    "Male",
    "Other",
    null
   ]
  },
  "complaints": {
   "type": "object",
   "title": "Complaints",
   "properties": {
    "items": {
     "title": "Complaints",
     "type": "array",
     "items": {
      "type": "object",
      "properties": {
       "complaint": {
        "title": "Complaint",
        "type": [
         "string",
         "null"
        ]
       },
       "duration": {
        "title": "Duration",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Under 1 week",
         "1-4 weeks",
         "1-6 months",
         "6-12 months",
         "Over 1 year",
         null
        ]
       },
       "severity": {
        "title": "Severity",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Mild",
         "Moderate",
         "Severe",
         null
        ]
       },
       "trend": {
        "title": "Since last visit",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "New",
         "Improved",
         "Same",
         "Worse",
         null
        ]
       }
      }
     }
    },
    "notes": {
     "title": "Notes",
     "type": [
      "string",
      "null"
     ]
    }
   }
  },
  "background": {
   "type": "object",
   "title": "Background",
   "properties": {
    "occupation": {
     "title": "Occupation",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Student",
      "Service",
      "Business",
      "Homemaker",
      "Manual labour",
      "Retired",
      "Other",
      null
     ]
    },
    "work_environment": {
     "title": "Work environment",
     "type": "array",
     "items": {
      "enum": [
       "Air-conditioned",
       "Non-AC",
       "Outdoor",
       "Dusty or fumes",
       "Desk or computer",
       "Frequent travel"
      ]
     },
     "uniqueItems": true
    },
    "past_history": {
     "title": "Past history",
     "type": "array",
     "items": {
      "enum": [
       "Diabetes",
       "Hypertension",
       "Asthma",
       "Thyroid",
       "Tuberculosis",
       "Heart disease",
       "Cancer",
       "Skin disease",
       "Surgery",
       "Allergy",
       "Other",
       "None"
      ]
     },
     "uniqueItems": true
    },
    "family_history": {
     "title": "Family history",
     "type": "array",
     "items": {
      "enum": [
       "Diabetes",
       "Hypertension",
       "Asthma",
       "Thyroid",
       "Tuberculosis",
       "Heart disease",
       "Cancer",
       "Skin disease",
       "Other",
       "None"
      ]
     },
     "uniqueItems": true
    }
   }
  },
  "lifestyle": {
   "type": "object",
   "title": "Diet and lifestyle",
   "properties": {
    "diet_type": {
     "title": "Diet",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Vegetarian",
      "Eggetarian",
      "Non-vegetarian",
      null
     ]
    },
    "appetite": {
     "title": "Appetite",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Good",
      "Variable",
      "Poor",
      null
     ]
    },
    "tastes": {
     "title": "Preferred tastes",
     "type": "array",
     "items": {
      "enum": [
       "Sweet",
       "Sour",
       "Salty",
       "Pungent",
       "Bitter",
       "Astringent"
      ]
     },
     "uniqueItems": true
    },
    "tea_coffee_per_day": {
     "title": "Tea or coffee per day (cups)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 0,
     "maximum": 30
    },
    "water_litres": {
     "title": "Water per day (litres)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 0,
     "maximum": 10
    },
    "incompatible_food": {
     "title": "Incompatible food habits",
     "type": "array",
     "items": {
      "enum": [
       "Milk with fish",
       "Fruit salad",
       "Milk with salty food",
       "Curd at night",
       "Ice cream or cold drinks",
       "None"
      ]
     },
     "uniqueItems": true
    },
    "exercise": {
     "title": "Exercise",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "None",
      "Occasional",
      "Regular",
      null
     ]
    },
    "habits": {
     "title": "Habits",
     "type": "array",
     "items": {
      "enum": [
       "Tobacco",
       "Alcohol",
       "Smoking",
       "None"
      ]
     },
     "uniqueItems": true
    }
   }
  },
  "physiology": {
   "type": "object",
   "title": "Digestion, sleep and mind",
   "properties": {
    "bowel_per_day": {
     "title": "Bowel movements per day",
     "type": [
      "number",
      "null"
     ],
     "minimum": 0,
     "maximum": 10
    },
    "stool": {
     "title": "Stool",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Hard",
      "Normal",
      "Loose",
      "Sticky",
      "Incomplete evacuation",
      null
     ]
    },
    "thirst": {
     "title": "Thirst",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Normal",
      "Excess",
      "Low",
      null
     ]
    },
    "sweat": {
     "title": "Sweating",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Normal",
      "Excess",
      "Low",
      "Foul smell",
      null
     ]
    },
    "sleep": {
     "title": "Sleep",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Sound",
      "Disturbed",
      "Insomnia",
      "Excess sleep",
      null
     ]
    },
    "stress": {
     "title": "Stress level",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "None",
      "Mild",
      "Moderate",
      "Severe",
      null
     ]
    },
    "temperament": {
     "title": "Temperament",
     "type": "array",
     "items": {
      "enum": [
       "Calm",
       "Irritable",
       "Anxious",
       "Fearful",
       "Jealous",
       "Low mood"
      ]
     },
     "uniqueItems": true
    },
    "menstrual_cycle": {
     "title": "Menstrual cycle",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Regular",
      "Irregular",
      "Absent",
      "Not applicable",
      null
     ]
    }
   }
  },
  "exam": {
   "type": "object",
   "title": "Examination",
   "properties": {
    "bp_systolic": {
     "title": "BP systolic (mmHg)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 50,
     "maximum": 260
    },
    "bp_diastolic": {
     "title": "BP diastolic (mmHg)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 30,
     "maximum": 160
    },
    "weight_kg": {
     "title": "Weight (kg)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 2,
     "maximum": 300
    },
    "height_cm": {
     "title": "Height (cm)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 40,
     "maximum": 230
    },
    "nadi": {
     "title": "Pulse (nadi)",
     "type": "array",
     "items": {
      "enum": [
       "Vata",
       "Pitta",
       "Kapha"
      ]
     },
     "uniqueItems": true
    },
    "tongue_coating": {
     "title": "Tongue coating",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "None",
      "White",
      "Yellow",
      "Brown",
      "Black spots",
      null
     ]
    },
    "tongue_features": {
     "title": "Tongue features",
     "type": "array",
     "items": {
      "enum": [
       "Dentate",
       "Scalloped",
       "Pale",
       "Red",
       "Cracked"
      ]
     },
     "uniqueItems": true
    },
    "chest": {
     "title": "Chest",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Clear",
      "Wheezing",
      "Crepitations",
      "Reduced air entry",
      null
     ]
    },
    "abdomen": {
     "title": "Abdomen",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Soft",
      "Tender",
      "Distended",
      null
     ]
    }
   }
  },
  "assessment": {
   "type": "object",
   "title": "Assessment",
   "properties": {
    "prakriti": {
     "title": "Prakriti",
     "type": "array",
     "items": {
      "enum": [
       "Vata",
       "Pitta",
       "Kapha"
      ]
     },
     "uniqueItems": true
    },
    "agni": {
     "title": "Agni",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Sama",
      "Manda",
      "Tikshna",
      "Vishama",
      null
     ]
    },
    "koshtha": {
     "title": "Koshtha",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Mridu",
      "Madhyama",
      "Krura",
      null
     ]
    },
    "ama": {
     "title": "Ama",
     "type": [
      "string",
      "null"
     ],
     "enum": [
      "Present",
      "Absent",
      null
     ]
    },
    "diagnosis": {
     "title": "Diagnosis",
     "type": [
      "string",
      "null"
     ]
    }
   }
  },
  "prescription": {
   "type": "object",
   "title": "Prescription and advice",
   "properties": {
    "items": {
     "title": "Medicines",
     "type": "array",
     "items": {
      "type": "object",
      "properties": {
       "medicine": {
        "title": "Medicine",
        "type": [
         "string",
         "null"
        ]
       },
       "form": {
        "title": "Form",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Churna",
         "Vati or tablet",
         "Kashaya",
         "Syrup",
         "Capsule",
         "Ghrita",
         "Taila",
         "Bhasma",
         "Other",
         null
        ]
       },
       "dose": {
        "title": "Dose",
        "type": [
         "string",
         "null"
        ]
       },
       "frequency": {
        "title": "Frequency",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Once daily",
         "Twice daily",
         "Three times daily",
         "Four times daily",
         "At bedtime",
         "As needed",
         null
        ]
       },
       "timing": {
        "title": "Timing",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Before food",
         "After food",
         "Empty stomach",
         "With food",
         "Bedtime",
         null
        ]
       },
       "anupana": {
        "title": "Taken with",
        "type": [
         "string",
         "null"
        ],
        "enum": [
         "Warm water",
         "Honey",
         "Milk",
         "Ghee",
         "Buttermilk",
         "Ginger juice",
         "Other",
         null
        ]
       },
       "days": {
        "title": "Days",
        "type": [
         "number",
         "null"
        ],
        "minimum": 1,
        "maximum": 365
       }
      }
     }
    },
    "advice": {
     "title": "Advice",
     "type": "array",
     "items": {
      "enum": [
       "Nasya",
       "Steam inhalation",
       "Dhumapana",
       "Pranayama",
       "Yoga",
       "Avoid cold food",
       "Avoid curd",
       "Avoid incompatible food",
       "Other"
      ]
     },
     "uniqueItems": true
    },
    "advice_notes": {
     "title": "Advice notes",
     "type": [
      "string",
      "null"
     ]
    },
    "next_visit_days": {
     "title": "Next visit after (days)",
     "type": [
      "number",
      "null"
     ],
     "minimum": 1,
     "maximum": 365
    }
   }
  }
 }
}$j$::jsonb);
