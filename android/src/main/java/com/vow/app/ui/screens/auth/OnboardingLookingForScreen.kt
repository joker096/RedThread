package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.LookingFor
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes

@Composable
fun OnboardingLookingForScreen(
    onNext: () -> Unit
) {
    var selectedLookingFor by remember { mutableStateOf<LookingFor?>(null) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Top,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Step 3 of 8",
            fontSize = 14.sp,
            color = VowColors.OnSurfaceVariant
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Who are you looking for?",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "You can change this later in settings",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(32.dp))

        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            LookingFor.values().forEach { lookingFor ->
                val isSelected = selectedLookingFor == lookingFor
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = androidx.compose.material3.CardDefaults.cardColors(
                        containerColor = if (isSelected) VowColors.Primary else VowColors.Surface,
                        contentColor = if (isSelected) VowColors.OnPrimary else VowColors.OnSurface
                    ),
                    shape = VowShapes.medium,
                    onClick = { selectedLookingFor = lookingFor }
                ) {
                    androidx.compose.foundation.layout.Row(
                        modifier = Modifier.padding(16.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = when (lookingFor) {
                                LookingFor.WOMEN -> "Women"
                                LookingFor.MEN -> "Men"
                                LookingFor.EVERYONE -> "Everyone"
                            },
                            fontSize = 18.sp,
                            fontWeight = if (isSelected) androidx.compose.ui.text.font.FontWeight.Medium else androidx.compose.ui.text.font.FontWeight.Normal
                        )
                        if (isSelected) {
                            Icon(
                                imageVector = androidx.compose.material.icons.Icons.Default.CheckCircle,
                                contentDescription = "Selected",
                                tint = VowColors.OnPrimary
                            )
                        }
                    }
                }
            }
        }

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.weight(1f))

        Button(
            onClick = { if (selectedLookingFor != null) onNext() },
            modifier = Modifier.fillMaxWidth(),
            enabled = selectedLookingFor != null,
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary,
                disabledContainerColor = VowColors.OnSurfaceMuted.copy(alpha = 0.3f)
            )
        ) {
            Text("Continue", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}